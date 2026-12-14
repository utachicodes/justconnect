/**
 * WhatsApp viewer channel: pure helpers translating between Meta's
 * WhatsApp Cloud API shapes and the neutral protocol. No HTTP, no
 * sockets, no fetch here — `relay.ts` wires this into the webhook
 * routes and the room registry. See `docs/whatsapp.md`.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import {
  isObject,
  type CommandResult,
  type Event,
  type Message,
  type Session,
} from "@justconnect/protocol";

/** WhatsApp text messages cap at 4096 chars; stay under with headroom. */
export const WHATSAPP_TEXT_LIMIT = 4000;

export const WHATSAPP_HELP_TEXT =
  "JustConnect on WhatsApp. Commands:\n" +
  "pair 123456 — pair this number with the code your bridge shows\n" +
  "/sessions — list sessions\n" +
  "/new [title] — start a new session\n" +
  "/stop — stop the current turn\n" +
  "/approve, /always, /deny — answer the latest permission request\n" +
  "Any other text is sent to your agent as a message.";

export const WHATSAPP_PAIRING_HINT =
  "Not paired yet. Start your bridge, read the 6-digit pairing code it shows, then send:\npair 123456";

/**
 * Meta webhook verification (GET): the challenge string when the
 * verify token matches, otherwise null.
 */
export function verifyWhatsAppWebhook(
  query: Record<string, string | string[] | undefined>,
  verifyToken: string,
): string | null {
  const mode = query["hub.mode"];
  const token = query["hub.verify_token"];
  const challenge = query["hub.challenge"];
  if (mode !== "subscribe" || token !== verifyToken || typeof challenge !== "string") return null;
  return challenge;
}

/**
 * Validates Meta's `X-Hub-Signature-256` header (hex HMAC-SHA256 of the
 * raw body with the app secret). Constant-time when lengths match.
 */
export function isValidWhatsAppSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!signatureHeader) return false;
  const expected = `sha256=${createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
  const given = Buffer.from(signatureHeader);
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

export interface WhatsAppInboundMessage {
  /** Sender phone number in international format, no "+" (Meta's wa_id). */
  from: string;
  /** Meta message id, unique per message; used to dedupe webhook retries. */
  id: string;
  text: string;
}

/** Extracts text messages from a webhook payload. Statuses and non-text types are skipped. */
export function parseWhatsAppInbound(payload: unknown): WhatsAppInboundMessage[] {
  const out: WhatsAppInboundMessage[] = [];
  if (!isObject(payload) || !Array.isArray(payload["entry"])) return out;
  for (const entry of payload["entry"]) {
    if (!isObject(entry) || !Array.isArray(entry["changes"])) continue;
    for (const change of entry["changes"]) {
      if (!isObject(change) || !isObject(change["value"])) continue;
      const value = change["value"];
      if (!Array.isArray(value["messages"])) continue;
      for (const message of value["messages"]) {
        if (!isObject(message) || typeof message["from"] !== "string" || typeof message["id"] !== "string") {
          continue;
        }
        if (message["type"] !== "text" || !isObject(message["text"])) continue;
        const body = message["text"]["body"];
        if (typeof body !== "string" || body.trim() === "") continue;
        out.push({ from: message["from"], id: message["id"], text: body });
      }
    }
  }
  return out;
}

/** A text command parsed from a WhatsApp message. */
export type WhatsAppCommand =
  | { kind: "pair"; code: string }
  | { kind: "sessions" }
  | { kind: "new"; title?: string }
  | { kind: "stop" }
  | { kind: "approve"; mode: "once" | "always" }
  | { kind: "deny" }
  | { kind: "help" }
  | { kind: "message"; text: string };

/**
 * Parses one WhatsApp text into a command. Slash commands are explicit;
 * `pair 123456` also works without the slash, since that is how people
 * type it after pairing instructions. Anything else is a message to
 * the agent, verbatim (never rewritten).
 */
export function parseWhatsAppCommand(raw: string): WhatsAppCommand {
  const text = raw.trim();
  const pair = /^\/?pair\s+(\d{6})$/i.exec(text);
  if (pair) return { kind: "pair", code: pair[1]! };
  if (!text.startsWith("/")) return { kind: "message", text: raw };
  const [head = "", ...rest] = text.slice(1).split(/\s+/);
  const arg = rest.join(" ").trim();
  switch (head.toLowerCase()) {
    case "sessions":
      return { kind: "sessions" };
    case "new":
      return arg ? { kind: "new", title: arg } : { kind: "new" };
    case "stop":
      return { kind: "stop" };
    case "approve":
      return { kind: "approve", mode: "once" };
    case "always":
      return { kind: "approve", mode: "always" };
    case "deny":
      return { kind: "deny" };
    case "pair":
      // Malformed pair attempt: fall through as a message is wrong too,
      // so surface it as help via a pair command with an empty code that
      // the caller rejects with instructions. Keep it simple: help.
      return { kind: "help" };
    default:
      return { kind: "help" };
  }
}

/** Splits text into WhatsApp-sized chunks on line boundaries where possible. */
export function chunkWhatsAppText(text: string, limit: number = WHATSAPP_TEXT_LIMIT): string[] {
  const trimmed = text.trim();
  if (trimmed === "") return [];
  if (trimmed.length <= limit) return [trimmed];
  const chunks: string[] = [];
  let current = "";
  for (const line of trimmed.split("\n")) {
    if (line.length > limit) {
      if (current) chunks.push(current);
      for (let i = 0; i < line.length; i += limit) chunks.push(line.slice(i, i + limit));
      current = "";
      continue;
    }
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > limit) {
      chunks.push(current);
      current = line;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function messageText(message: Message): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

/**
 * Per-phone outbound translation state. Events arrive exactly as a web
 * viewer receives them; the translator decides what becomes a WhatsApp
 * text. Assistant replies are sent once, when the turn goes idle, so a
 * streaming answer does not become a stream of paid messages.
 * Permission requests are sent immediately and remembered so
 * /approve, /always and /deny can answer the latest one (the reply
 * values match the web client's: "once", "always", "reject").
 */
export class WhatsAppTranslator {
  private readonly assistantText = new Map<string, string>();
  private readonly sentText = new Map<string, string>();
  private latestPermissionID: string | undefined;

  /** Texts to send to the phone for this event (already chunked). */
  handleEvent(event: Event): string[] {
    switch (event.type) {
      case "message.upsert": {
        const { message } = event.properties;
        if (message.role === "assistant") {
          this.assistantText.set(message.sessionID, messageText(message));
        }
        return [];
      }
      case "status.change": {
        if (event.properties.status !== "idle") return [];
        const sessionID = event.properties.sessionID;
        const text = this.assistantText.get(sessionID) ?? "";
        if (text === "" || text === this.sentText.get(sessionID)) return [];
        this.sentText.set(sessionID, text);
        return chunkWhatsAppText(text);
      }
      case "permission.ask": {
        const request = event.properties.request;
        this.latestPermissionID = request.id;
        const lines = [`Permission needed: ${request.title ?? `Allow ${request.kind}?`}`];
        if (request.patterns && request.patterns.length > 0) lines.push(request.patterns.join("\n"));
        lines.push("Reply /approve, /always or /deny.");
        return chunkWhatsAppText(lines.join("\n"));
      }
      case "question.ask": {
        const request = event.properties.request;
        const lines = [`Question from your agent: ${request.questions[0]?.question ?? ""}`];
        lines.push("Answer in the web app for now; questions are not answerable over WhatsApp yet.");
        return chunkWhatsAppText(lines.join("\n"));
      }
      case "error":
        return chunkWhatsAppText(`Error: ${event.properties.message}`);
      default:
        return [];
    }
  }

  /** The most recent unanswered permission request id, if any. */
  takeLatestPermission(): string | undefined {
    const id = this.latestPermissionID;
    this.latestPermissionID = undefined;
    return id;
  }

  /** Clears the remembered permission when the bridge reports the reply. */
  notePermissionReplied(requestID: string): void {
    if (this.latestPermissionID === requestID) this.latestPermissionID = undefined;
  }

  /** Renders a command result as WhatsApp texts for the issuing phone. */
  renderResult(kind: WhatsAppCommand["kind"], result: CommandResult): string[] {
    if (!result.ok) return chunkWhatsAppText(`Failed: ${result.error ?? "command failed"}`);
    switch (kind) {
      case "sessions": {
        const sessions = (Array.isArray(result.result) ? result.result : []) as Session[];
        if (sessions.length === 0) return ["No sessions yet. Send any text to start one, or /new."];
        const lines = sessions.map(
          (s) => `- ${s.title || s.id} (${s.status})`,
        );
        return chunkWhatsAppText(`Sessions:\n${lines.join("\n")}`);
      }
      case "new": {
        const session = result.result as Session | undefined;
        return [`Started session ${session?.title ?? ""}${session ? ` (${session.id})` : ""}`.trim()];
      }
      case "approve":
      case "deny":
        return ["Done."];
      default:
        return [];
    }
  }
}
