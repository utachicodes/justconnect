import { randomBytes, randomUUID } from "node:crypto";
import {
  isValidPairingCode,
  type AgentInfo,
  type EnvironmentInfo,
  type Event,
  type Snapshot,
} from "@justconnect/protocol";

/** The environment a bridge declares in `bridge.hello`, if well-formed. */
export function normalizeDeclaredEnvironment(value: unknown): EnvironmentInfo | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!id || !name) return undefined;
  return {
    id,
    name,
    ...(typeof raw.platform === "string" && raw.platform.trim()
      ? { platform: raw.platform.trim() }
      : {}),
  };
}

export interface SocketLike {
  send(data: string): void;
}

export interface RoomOptions {
  codeTTLms: number;
  resumeGraceMs: number;
  maxReplay: number;
  maxViewers: number;
}

export const defaultRoomOptions: RoomOptions = {
  codeTTLms: 15 * 60_000,
  resumeGraceMs: 5 * 60_000,
  maxReplay: 2000,
  maxViewers: 4,
};

export interface Room {
  id: string;
  code: string;
  token: string;
  agent: AgentInfo | null;
  /** This bridge's declared environment (synthesized when undeclared). */
  environment: EnvironmentInfo;
  snapshot: Snapshot | null;
  replay: Event[];
  bridge: SocketLike | null;
  viewers: Map<string, SocketLike>;
  /** Disconnected viewer tokens that may still resume, mapped to their expiry (ms). */
  resumableViewers: Map<string, number>;
  createdAt: number;
  expiresAt: number;
  lastSeq: number;
  offline: boolean;
}

/**
 * In-memory room registry. A room is one bridge instance; viewers pair with
 * its 6-digit code and keep a bearer token for resume. Swap this for Redis
 * when running more than one relay process.
 */
export class RoomRegistry {
  private readonly rooms = new Map<string, Room>();

  constructor(
    private readonly options: RoomOptions = defaultRoomOptions,
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.rooms.size;
  }

  /** Room summaries for the admin endpoint — no codes or tokens. */
  list(): Array<{
    id: string;
    agent: string | null;
    environment: EnvironmentInfo;
    online: boolean;
    viewers: number;
    lastSeq: number;
  }> {
    return [...this.rooms.values()].map((room) => ({
      id: room.id,
      agent: room.agent?.platform ?? null,
      environment: room.environment,
      online: !room.offline,
      viewers: room.viewers.size,
      lastSeq: room.lastSeq,
    }));
  }

  /** Rooms grouped by environment — one entry per declared environment. */
  listEnvironments(): Array<{
    environment: EnvironmentInfo;
    online: boolean;
    rooms: number;
  }> {
    const byID = new Map<string, { environment: EnvironmentInfo; online: boolean; rooms: number }>();
    for (const room of this.rooms.values()) {
      const existing = byID.get(room.environment.id);
      if (existing) {
        existing.online = existing.online || !room.offline;
        existing.rooms += 1;
      } else {
        byID.set(room.environment.id, {
          environment: room.environment,
          online: !room.offline,
          rooms: 1,
        });
      }
    }
    return [...byID.values()].sort((a, b) =>
      a.environment.name.localeCompare(b.environment.name),
    );
  }

  get viewerCount(): number {
    let count = 0;
    for (const room of this.rooms.values()) count += room.viewers.size;
    return count;
  }

  private token(): string {
    return randomBytes(24).toString("hex");
  }

  registerBridge(
    code: string,
    token: string,
    agent: AgentInfo,
    environment?: EnvironmentInfo,
  ): { room: Room; reconnected: boolean } {
    if (!isValidPairingCode(code)) throw new Error("Invalid pairing code.");
    if (token.length < 32) throw new Error("Invalid bridge token.");
    const declared =
      normalizeDeclaredEnvironment(environment) ??
      normalizeDeclaredEnvironment(agent.environment);

    const existing = this.rooms.get(code);
    if (existing) {
      if (existing.token !== token) throw new Error("That pairing code is already claimed.");
      existing.agent = agent;
      if (declared) existing.environment = declared;
      existing.expiresAt = this.now() + this.options.codeTTLms;
      existing.offline = false;
      return { room: existing, reconnected: true };
    }

    const room: Room = {
      id: randomUUID(),
      code,
      token,
      agent,
      environment: declared ?? {
        id: `env-${randomUUID()}`,
        name: agent.platform ?? "default",
        ...(agent.environment?.platform ? { platform: agent.environment.platform } : {}),
      },
      snapshot: null,
      replay: [],
      bridge: null,
      viewers: new Map(),
      resumableViewers: new Map(),
      createdAt: this.now(),
      expiresAt: this.now() + this.options.codeTTLms,
      lastSeq: 0,
      offline: true,
    };
    this.rooms.set(code, room);
    return { room, reconnected: false };
  }

  byCode(code: string): Room | undefined {
    return this.rooms.get(code);
  }

  byViewerToken(token: string): Room | undefined {
    for (const room of this.rooms.values()) {
      if (room.viewers.has(token)) return room;
      const expiresAt = room.resumableViewers.get(token);
      if (expiresAt !== undefined) {
        if (expiresAt > this.now()) return room;
        room.resumableViewers.delete(token);
      }
    }
    return undefined;
  }

  attachBridge(room: Room, socket: SocketLike): void {
    room.bridge = socket;
    room.offline = false;
  }

  detachBridge(room: Room, socket?: SocketLike): boolean {
    // A reconnect may already have replaced this socket; its late close
    // must not detach the live bridge.
    if (socket && room.bridge !== socket) return false;
    room.bridge = null;
    room.offline = true;
    room.expiresAt = Math.max(room.expiresAt, this.now() + this.options.resumeGraceMs);
    return true;
  }

  pair(code: string, socket: SocketLike): { room: Room; token: string } {
    const room = this.rooms.get(code);
    if (!room) throw new Error("No bridge found for that code.");
    if (!room.bridge) throw new Error("That bridge is offline.");
    if (this.now() > room.expiresAt) throw new Error("That pairing code has expired.");
    if (room.viewers.size >= this.options.maxViewers) throw new Error("Too many devices paired.");
    const token = this.token();
    room.viewers.set(token, socket);
    return { room, token };
  }

  resume(token: string, socket: SocketLike): { room: Room; token: string } {
    const room = this.byViewerToken(token);
    if (!room) throw new Error("Session expired. Pair again with the code.");
    room.resumableViewers.delete(token);
    room.viewers.set(token, socket);
    return { room, token };
  }

  /**
   * A viewer socket disconnected. Free the live slot but keep the token
   * resumable for the grace window, mirroring detachBridge. When the
   * socket is given, only detach it if it is still the registered one —
   * a late close from a socket superseded by resume() is a no-op.
   */
  detachViewer(room: Room, token: string, socket?: SocketLike): boolean {
    if (socket && room.viewers.get(token) !== socket) return false;
    if (!room.viewers.delete(token)) return false;
    room.resumableViewers.set(token, this.now() + this.options.resumeGraceMs);
    return true;
  }

  removeViewer(room: Room, token: string): void {
    room.viewers.delete(token);
    room.resumableViewers.delete(token);
  }

  applySnapshot(room: Room, snapshot: Snapshot): void {
    room.snapshot = snapshot;
    room.replay = room.replay.filter((event) => event.seq > snapshot.seq);
    room.lastSeq = Math.max(room.lastSeq, snapshot.seq);
  }

  /**
   * Buffer an event for replay. Returns false when the event is dropped:
   * at or below the current snapshot seq (already covered by the
   * snapshot) or a duplicate of a seq already buffered. Callers must not
   * broadcast dropped events live either.
   */
  pushEvent(room: Room, event: Event): boolean {
    if (room.snapshot && event.seq <= room.snapshot.seq) return false;
    if (room.replay.some((buffered) => buffered.seq === event.seq)) return false;
    room.replay.push(event);
    room.lastSeq = Math.max(room.lastSeq, event.seq);
    if (room.replay.length > this.options.maxReplay) {
      room.replay.splice(0, room.replay.length - this.options.maxReplay);
    }
    return true;
  }

  /** Drop rooms that can never be paired or resumed again. */
  cleanup(): number {
    let removed = 0;
    for (const [code, room] of this.rooms) {
      for (const [token, expiresAt] of room.resumableViewers) {
        if (expiresAt <= this.now()) room.resumableViewers.delete(token);
      }
      if (!room.bridge && room.viewers.size === 0 && this.now() > room.expiresAt) {
        this.rooms.delete(code);
        removed += 1;
      }
    }
    return removed;
  }
}
