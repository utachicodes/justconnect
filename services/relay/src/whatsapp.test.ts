import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  chunkWhatsAppText,
  isValidWhatsAppSignature,
  parseWhatsAppCommand,
  parseWhatsAppInbound,
  verifyWhatsAppWebhook,
  WhatsAppTranslator,
  type WhatsAppInboundMessage,
} from "./whatsapp.js";

const signed = (body: string, secret: string): string =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

describe("webhook verification", () => {
  it("returns the challenge only for a matching subscribe request", () => {
    const q = { "hub.mode": "subscribe", "hub.verify_token": "tok", "hub.challenge": "42" };
    expect(verifyWhatsAppWebhook(q, "tok")).toBe("42");
    expect(verifyWhatsAppWebhook(q, "other")).toBeNull();
    expect(verifyWhatsAppWebhook({ ...q, "hub.mode": "unsubscribe" }, "tok")).toBeNull();
    expect(verifyWhatsAppWebhook({}, "tok")).toBeNull();
  });

  it("validates the Meta body signature", () => {
    const body = '{"entry":[]}';
    expect(isValidWhatsAppSignature(body, signed(body, "s3cret"), "s3cret")).toBe(true);
    expect(isValidWhatsAppSignature(body, signed(body, "s3cret"), "wrong")).toBe(false);
    expect(isValidWhatsAppSignature(`${body}x`, signed(body, "s3cret"), "s3cret")).toBe(false);
    expect(isValidWhatsAppSignature(body, undefined, "s3cret")).toBe(false);
  });
});

describe("parseWhatsAppInbound", () => {
  it("extracts text messages and skips statuses and non-text", () => {
    const payload = {
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  { from: "221770000000", id: "wamid.1", type: "text", text: { body: "hello agent" } },
                  { from: "221770000000", id: "wamid.2", type: "image", image: {} },
                  { from: "221770000000", id: "wamid.3", type: "text", text: { body: "  " } },
                ],
                statuses: [{ id: "wamid.0", status: "delivered" }],
              },
            },
          ],
        },
      ],
    };
    const got: WhatsAppInboundMessage[] = parseWhatsAppInbound(payload);
    expect(got).toEqual([{ from: "221770000000", id: "wamid.1", text: "hello agent" }]);
    expect(parseWhatsAppInbound(null)).toEqual([]);
    expect(parseWhatsAppInbound({})).toEqual([]);
  });
});

describe("parseWhatsAppCommand", () => {
  it("parses pair with and without slash", () => {
    expect(parseWhatsAppCommand("pair 123456")).toEqual({ kind: "pair", code: "123456" });
    expect(parseWhatsAppCommand("/pair 123456")).toEqual({ kind: "pair", code: "123456" });
    expect(parseWhatsAppCommand("/pair nope")).toEqual({ kind: "help" });
  });

  it("parses slash commands", () => {
    expect(parseWhatsAppCommand("/sessions")).toEqual({ kind: "sessions" });
    expect(parseWhatsAppCommand("/new")).toEqual({ kind: "new" });
    expect(parseWhatsAppCommand("/new Fix the tests")).toEqual({ kind: "new", title: "Fix the tests" });
    expect(parseWhatsAppCommand("/stop")).toEqual({ kind: "stop" });
    expect(parseWhatsAppCommand("/approve")).toEqual({ kind: "approve", mode: "once" });
    expect(parseWhatsAppCommand("/always")).toEqual({ kind: "approve", mode: "always" });
    expect(parseWhatsAppCommand("/deny")).toEqual({ kind: "deny" });
    expect(parseWhatsAppCommand("/help")).toEqual({ kind: "help" });
    expect(parseWhatsAppCommand("/bogus")).toEqual({ kind: "help" });
  });

  it("treats anything else as a verbatim message", () => {
    expect(parseWhatsAppCommand("  run the tests please  ")).toEqual({
      kind: "message",
      text: "  run the tests please  ",
    });
  });
});

describe("chunkWhatsAppText", () => {
  it("keeps short text whole and splits long text", () => {
    expect(chunkWhatsAppText("hello")).toEqual(["hello"]);
    expect(chunkWhatsAppText("")).toEqual([]);
    const long = Array.from({ length: 30 }, (_, i) => `line ${i} ${"x".repeat(50)}`).join("\n");
    const chunks = chunkWhatsAppText(long, 200);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 200)).toBe(true);
    const oneLine = chunkWhatsAppText("y".repeat(450), 200);
    expect(oneLine.map((c) => c.length)).toEqual([200, 200, 50]);
  });
});

const assistantUpsert = (sessionID: string, id: string, text: string) =>
  ({
    seq: 1,
    at: 1,
    type: "message.upsert",
    properties: {
      message: { id, sessionID, role: "assistant", createdAt: 1, parts: [{ id: "p1", type: "text", text }] },
    },
  }) as never;

const statusIdle = (sessionID: string) =>
  ({ seq: 2, at: 2, type: "status.change", properties: { sessionID, status: "idle" } }) as never;

describe("WhatsAppTranslator", () => {
  it("sends an assistant reply once, when the turn goes idle", () => {
    const t = new WhatsAppTranslator();
    expect(t.handleEvent(assistantUpsert("s1", "m1", "Hel"))).toEqual([]);
    expect(t.handleEvent(assistantUpsert("s1", "m1", "Hello there"))).toEqual([]);
    expect(t.handleEvent(statusIdle("s1"))).toEqual(["Hello there"]);
    // A second idle with no new text sends nothing.
    expect(t.handleEvent(statusIdle("s1"))).toEqual([]);
  });

  it("surfaces permission requests and remembers the latest one", () => {
    const t = new WhatsAppTranslator();
    const out = t.handleEvent({
      seq: 3,
      at: 3,
      type: "permission.ask",
      properties: {
        request: { id: "req-9", sessionID: "s1", kind: "bash", title: "Run command?", patterns: ["rm x"], createdAt: 3 },
      },
    } as never);
    expect(out[0]).toContain("Permission needed: Run command?");
    expect(out[0]).toContain("/approve");
    expect(t.takeLatestPermission()).toBe("req-9");
    expect(t.takeLatestPermission()).toBeUndefined();
  });

  it("renders session lists and failures as texts", () => {
    const t = new WhatsAppTranslator();
    expect(
      t.renderResult("sessions", {
        id: "c1",
        ok: true,
        result: [{ id: "s1", title: "Fix tests", status: "idle", createdAt: 1, updatedAt: 1 }],
      } as never),
    ).toEqual(["Sessions:\n- Fix tests (idle)"]);
    expect(t.renderResult("sessions", { id: "c2", ok: false, error: "Bridge is offline." })).toEqual([
      "Failed: Bridge is offline.",
    ]);
    expect(t.renderResult("sessions", { id: "c3", ok: true, result: [] })).toEqual([
      "No sessions yet. Send any text to start one, or /new.",
    ]);
  });
});
