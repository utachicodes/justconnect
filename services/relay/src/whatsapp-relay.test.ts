import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { isObject, type AnyEnvelope } from "@justconnect/protocol";
import { createRelay, type RelayInstance } from "./relay.js";

const agent = {
  platform: "opencode",
  name: "OpenCode",
  capabilities: {
    sessions: true, history: true, permissions: true, questions: true,
    attachments: true, abort: true, models: true,
  },
};

const instances: RelayInstance[] = [];
const sockets: WebSocket[] = [];

const settle = (ms = 150): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function eventually(predicate: () => boolean, ms = 3000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await settle(10);
  }
  return predicate();
}

interface SentText {
  to: string;
  text: string;
}

async function startWhatsAppRelay(sent: SentText[]) {
  const relay = createRelay({
    port: 0,
    host: "127.0.0.1",
    codeTTLms: 60_000,
    resumeGraceMs: 60_000,
    maxReplay: 100,
    maxViewers: 4,
    whatsapp: {
      verifyToken: "vtok",
      appSecret: "s3cret",
      accessToken: "unused",
      phoneNumberId: "12345",
      sendText: async (to, text) => {
        sent.push({ to, text });
      },
    },
  });
  instances.push(relay);
  await relay.listen();
  const address = relay.server.address();
  if (!address || typeof address === "string") throw new Error("No TCP address");
  return { relay, port: address.port, wsUrl: `ws://127.0.0.1:${address.port}/ws` };
}

function collect(ws: WebSocket) {
  const seen: AnyEnvelope[] = [];
  const onMessage = (data: Buffer) => {
    const envelope = JSON.parse(data.toString()) as AnyEnvelope;
    if (isObject(envelope)) seen.push(envelope);
  };
  ws.on("message", onMessage);
  return seen;
}

const commandsOf = (seen: AnyEnvelope[]) =>
  seen.flatMap((e) => (e.t === "command" ? [e.command] : []));

let messageCounter = 0;
async function postWhatsAppText(
  port: number,
  from: string,
  text: string,
  opts: { sign?: boolean; id?: string } = {},
): Promise<Response> {
  messageCounter += 1;
  const payload = {
    entry: [
      {
        changes: [
          {
            value: {
              messages: [
                { from, id: opts.id ?? `wamid.${messageCounter}`, type: "text", text: { body: text } },
              ],
            },
          },
        ],
      },
    ],
  };
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.sign ?? true) {
    headers["x-hub-signature-256"] = `sha256=${createHmac("sha256", "s3cret").update(body).digest("hex")}`;
  }
  return fetch(`http://127.0.0.1:${port}/whatsapp/webhook`, { method: "POST", headers, body });
}

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  for (const relay of instances.splice(0)) await relay.close();
});

describe("WhatsApp webhook over a live relay", () => {
  it("verifies the subscription and rejects bad signatures", async () => {
    const sent: SentText[] = [];
    const { port } = await startWhatsAppRelay(sent);
    const ok = await fetch(
      `http://127.0.0.1:${port}/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=vtok&hub.challenge=xyz`,
    );
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("xyz");

    const bad = await fetch(
      `http://127.0.0.1:${port}/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=xyz`,
    );
    expect(bad.status).toBe(403);

    const unsigned = await postWhatsAppText(port, "221770000000", "hello", { sign: false });
    expect(unsigned.status).toBe(401);

    const signedRes = await postWhatsAppText(port, "221770000000", "hello");
    expect(signedRes.status).toBe(200);
    expect(await eventually(() => sent.some((s) => s.text.includes("Not paired yet")))).toBe(true);
  });

  it("pairs, relays commands, forwards replies once, and answers permissions", async () => {
    const sent: SentText[] = [];
    const { port, wsUrl } = await startWhatsAppRelay(sent);
    const phone = "221770000000";

    const bridge = new WebSocket(wsUrl);
    sockets.push(bridge);
    const bridgeSeen = collect(bridge);
    await new Promise<void>((resolve) => bridge.once("open", resolve));
    bridge.send(JSON.stringify({ t: "bridge.hello", code: "424242", token: "b".repeat(48), agent }));
    await settle(100);
    bridge.send(
      JSON.stringify({
        t: "snapshot",
        snapshot: {
          seq: 0, agent, models: [], sessions: [], messages: {}, permissions: [], questions: [],
          statuses: {}, selectedSessionID: "s1",
        },
      }),
    );

    // Wrong code first, then the right one.
    await postWhatsAppText(port, phone, "pair 000000");
    expect(await eventually(() => sent.some((s) => s.text.startsWith("Pairing failed")))).toBe(true);
    await postWhatsAppText(port, phone, "pair 424242");
    expect(await eventually(() => sent.some((s) => s.text.startsWith("Paired with OpenCode")))).toBe(true);

    // Plain text becomes message.send to the bridge, exactly once even on retry.
    const first = await postWhatsAppText(port, phone, "run the tests", { id: "wamid.dedupe" });
    expect(first.status).toBe(200);
    expect(
      await eventually(() =>
        commandsOf(bridgeSeen).some(
          (c) => c.type === "message.send" && c.properties.text === "run the tests",
        ),
      ),
    ).toBe(true);
    await postWhatsAppText(port, phone, "run the tests", { id: "wamid.dedupe" });
    await settle(200);
    expect(
      commandsOf(bridgeSeen).filter((c) => c.type === "message.send" && c.properties.text === "run the tests"),
    ).toHaveLength(1);

    // /sessions round-trips through the bridge result.
    await postWhatsAppText(port, phone, "/sessions");
    expect(
      await eventually(() => commandsOf(bridgeSeen).some((c) => c.type === "session.list")),
    ).toBe(true);
    const listCmd = commandsOf(bridgeSeen).find((c) => c.type === "session.list")!;
    bridge.send(
      JSON.stringify({
        t: "result",
        result: {
          id: listCmd.id,
          ok: true,
          result: [{ id: "s1", title: "Fix tests", status: "idle", createdAt: 1, updatedAt: 1 }],
        },
      }),
    );
    expect(await eventually(() => sent.some((s) => s.text.includes("Fix tests")))).toBe(true);

    // Assistant reply is forwarded once, at idle.
    let seq = 1;
    const emit = (type: string, properties: unknown) =>
      bridge.send(JSON.stringify({ t: "event", event: { seq: seq++, at: seq, type, properties } }));
    emit("message.upsert", {
      message: { id: "m1", sessionID: "s1", role: "assistant", createdAt: 1, parts: [{ id: "p1", type: "text", text: "Working" }] },
    });
    emit("message.upsert", {
      message: { id: "m1", sessionID: "s1", role: "assistant", createdAt: 1, parts: [{ id: "p1", type: "text", text: "Done: tests pass" }] },
    });
    emit("status.change", { sessionID: "s1", status: "idle" });
    expect(await eventually(() => sent.some((s) => s.text === "Done: tests pass"))).toBe(true);
    emit("status.change", { sessionID: "s1", status: "idle" });
    await settle(200);
    expect(sent.filter((s) => s.text === "Done: tests pass")).toHaveLength(1);

    // Permission request forwards, /approve answers it once.
    emit("permission.ask", {
      request: { id: "req-1", sessionID: "s1", kind: "bash", title: "Run command?", patterns: ["npm test"], createdAt: 1 },
    });
    expect(await eventually(() => sent.some((s) => s.text.includes("Permission needed")))).toBe(true);
    await postWhatsAppText(port, phone, "/approve");
    expect(
      await eventually(() =>
        commandsOf(bridgeSeen).some(
          (c) => c.type === "permission.reply" && c.properties.requestID === "req-1" && c.properties.reply === "once",
        ),
      ),
    ).toBe(true);

    // /stop aborts the selected session.
    await postWhatsAppText(port, phone, "/stop");
    expect(
      await eventually(() =>
        commandsOf(bridgeSeen).some((c) => c.type === "message.abort" && c.properties.sessionID === "s1"),
      ),
    ).toBe(true);
  });
});
