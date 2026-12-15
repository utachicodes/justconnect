import type { Command, CommandResult } from "./commands.js";
import type { Event } from "./events.js";
import type { AgentInfo, EnvironmentInfo, Snapshot } from "./types.js";

/** One WebSocket, two roles. The first message a socket sends declares its role. */
export type BridgeToRelay =
  | {
      t: "bridge.hello";
      code: string;
      token: string;
      agent: AgentInfo;
      /** This bridge's environment declaration. Optional for forward compatibility. */
      environment?: EnvironmentInfo;
    }
  | { t: "snapshot"; snapshot: Snapshot }
  | { t: "event"; event: Event }
  | { t: "result"; result: CommandResult }
  | { t: "ping"; at: number };

export type RelayToBridge =
  | { t: "bridge.ack"; roomID: string; codeExpiresAt: number }
  | { t: "command"; command: Command }
  | { t: "bridge.pong"; at: number }
  | { t: "error"; message: string };

export type ViewerToRelay =
  | { t: "pair"; code: string }
  | { t: "resume"; token: string }
  | { t: "command"; command: Command }
  | { t: "ping"; at: number };

export type RelayToViewer =
  | {
      t: "paired";
      token: string;
      roomID: string;
      agent: AgentInfo | null;
      snapshot: Snapshot | null;
      replay: Event[];
      /** The room's environment, when the bridge declares one. */
      environment?: EnvironmentInfo;
    }
  | { t: "event"; event: Event }
  | { t: "snapshot"; snapshot: Snapshot }
  | { t: "result"; result: CommandResult }
  | { t: "pong"; at: number }
  | { t: "bridge.offline"; offline: boolean }
  | { t: "error"; message: string };

export type AnyEnvelope = BridgeToRelay | RelayToBridge | ViewerToRelay | RelayToViewer;

export const PAIRING_CODE_LENGTH = 6;
export const VIEWER_TOKEN_BYTES = 24;
export const BRIDGE_TOKEN_BYTES = 24;

/** Minimal structural checks so a malformed frame can't crash a room. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseEnvelope(raw: string): AnyEnvelope | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isObject(parsed) || typeof parsed.t !== "string") return undefined;
  return parsed as unknown as AnyEnvelope;
}

export function normalizePairingCode(input: string): string {
  return input.replace(/\D/g, "").slice(0, PAIRING_CODE_LENGTH);
}

export function isValidPairingCode(code: string): boolean {
  return /^\d{6}$/.test(code);
}
