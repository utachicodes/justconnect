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
const token = "c".repeat(48);
const instances: RelayInstance[] = [];
const sockets: WebSocket[] = [];

function connect(url: string): WebSocket {
  const ws = new WebSocket(url);
  sockets.push(ws);
  return ws;
}

function next(ws: WebSocket, match: (envelope: AnyEnvelope) => boolean, ms = 3000): Promise<AnyEnvelope> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for WebSocket message."));
    }, ms);
    const onMessage = (data: Buffer) => {
      const envelope = JSON.parse(data.toString()) as AnyEnvelope;
      if (!isObject(envelope) || !match(envelope)) return;
      cleanup();
      resolve(envelope);
    };
    const cleanup = () => {
      clearTimeout(timer);
      ws.off("message", onMessage);
    };
    ws.on("message", onMessage);
  });
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const relay of instances.splice(0)) await relay.close();
});

describe("relay WebSocket flow", () => {
  it("pairs a viewer with a bridge and routes events and command results", async () => {
    const relay = createRelay({
      port: 0,
      host: "127.0.0.1",
      codeTTLms: 60_000,
      resumeGraceMs: 60_000,
      maxReplay: 100,
      maxViewers: 4,
    });
    instances.push(relay);
    await relay.listen();
    const address = relay.server.address();
    if (!address || typeof address === "string") throw new Error("No TCP address");
    const url = `ws://127.0.0.1:${address.port}/ws`;

    const bridge = connect(url);
    await new Promise<void>((resolve) => bridge.once("open", resolve));
    const ackPromise = next(bridge, (e) => e.t === "bridge.ack");
    bridge.send(JSON.stringify({ t: "bridge.hello", code: "123456", token, agent }));
    const ack = await ackPromise;
    expect(ack.t).toBe("bridge.ack");

    const viewer = connect(url);
    await new Promise<void>((resolve) => viewer.once("open", resolve));
    const pairedPromise = next(viewer, (e) => e.t === "paired");
    viewer.send(JSON.stringify({ t: "pair", code: "123456" }));
    const paired = await pairedPromise;
    expect(paired.t).toBe("paired");
    if (paired.t !== "paired") return;
    expect(paired.agent?.platform).toBe("opencode");

    const snapshotPromise = next(viewer, (e) => e.t === "snapshot");
    bridge.send(JSON.stringify({
      t: "snapshot",
      snapshot: {
        seq: 1, agent, models: [], sessions: [], messages: {},
        permissions: [], questions: [], statuses: {},
      },
    }));
    const snapshot = await snapshotPromise;
    expect(snapshot.t).toBe("snapshot");

    const event = {
      seq: 2, at: 10, type: "log" as const,
      properties: { level: "info" as const, message: "hello" },
    };
    const forwardedPromise = next(viewer, (e) => "event" in e && e.event?.type === "log");
    bridge.send(JSON.stringify({ t: "event", event }));
    const forwarded = await forwardedPromise;
    expect(forwarded.t).toBe("event");

    const commandPromise = next(bridge, (e) => e.t === "command");
    viewer.send(JSON.stringify({
      t: "command",
      command: { id: "cmd-1", type: "ping", properties: {} },
    }));
    const command = await commandPromise;
    expect(command.t).toBe("command");
    expect(command.command?.id).toBe("cmd-1");

    const resultPromise = next(viewer, (e) => "result" in e && e.result?.id === "cmd-1");
    bridge.send(JSON.stringify({
      t: "result", result: { id: "cmd-1", ok: true, result: { pong: true } },
    }));
    const result = await resultPromise;
    expect(result.t).toBe("result");
    if (result.t === "result") expect(result.result.ok).toBe(true);
  });

  it("rejects an invalid bridge token without taking the relay down", async () => {
    const relay = createRelay({
      port: 0,
      host: "127.0.0.1",
      codeTTLms: 60_000,
      resumeGraceMs: 60_000,
      maxReplay: 100,
      maxViewers: 4,
    });
    instances.push(relay);
    await relay.listen();
    const address = relay.server.address();
    if (!address || typeof address === "string") throw new Error("No TCP address");
    const url = `ws://127.0.0.1:${address.port}/ws`;

    const bad = connect(url);
    await new Promise<void>((resolve) => bad.once("open", resolve));
    const errorPromise = next(bad, (e) => e.t === "error");
    bad.send(JSON.stringify({ t: "bridge.hello", code: "123456", token: "short", agent }));
    expect((await errorPromise).t).toBe("error");

    // The relay is still serving: a valid hello on the same socket succeeds.
    const ackPromise = next(bad, (e) => e.t === "bridge.ack");
    bad.send(JSON.stringify({ t: "bridge.hello", code: "123456", token, agent }));
    expect((await ackPromise).t).toBe("bridge.ack");
  });

  it("lets a live bridge refresh its pairing code", async () => {
    const relay = createRelay({
      port: 0,
      host: "127.0.0.1",
      codeTTLms: 60_000,
      resumeGraceMs: 60_000,
      maxReplay: 100,
      maxViewers: 4,
    });
    instances.push(relay);
    await relay.listen();
    const address = relay.server.address();
    if (!address || typeof address === "string") throw new Error("No TCP address");
    const url = `ws://127.0.0.1:${address.port}/ws`;

    const bridge = connect(url);
    await new Promise<void>((resolve) => bridge.once("open", resolve));
    const ackPromise = next(bridge, (e) => e.t === "bridge.ack");
    bridge.send(JSON.stringify({ t: "bridge.hello", code: "123456", token, agent }));
    const first = await ackPromise;
    if (first.t !== "bridge.ack") throw new Error("No ack");

    const refreshPromise = next(bridge, (e) => e.t === "bridge.ack");
    bridge.send(JSON.stringify({ t: "bridge.hello", code: "123456", token, agent }));
    const refreshed = await refreshPromise;
    if (refreshed.t !== "bridge.ack") throw new Error("No refresh ack");
    expect(refreshed.roomID).toBe(first.roomID);
    expect(refreshed.codeExpiresAt).toBeGreaterThanOrEqual(first.codeExpiresAt);
  });
});
