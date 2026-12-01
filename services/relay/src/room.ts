import { randomBytes, randomUUID } from "node:crypto";
import {
  isValidPairingCode,
  type AgentInfo,
  type Event,
  type Snapshot,
} from "@justconnect/protocol";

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
  snapshot: Snapshot | null;
  replay: Event[];
  bridge: SocketLike | null;
  viewers: Map<string, SocketLike>;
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
  list(): Array<{ id: string; agent: string | null; online: boolean; viewers: number; lastSeq: number }> {
    return [...this.rooms.values()].map((room) => ({
      id: room.id,
      agent: room.agent?.platform ?? null,
      online: !room.offline,
      viewers: room.viewers.size,
      lastSeq: room.lastSeq,
    }));
  }

  get viewerCount(): number {
    let count = 0;
    for (const room of this.rooms.values()) count += room.viewers.size;
    return count;
  }

  private token(): string {
    return randomBytes(24).toString("hex");
  }

  registerBridge(code: string, token: string, agent: AgentInfo): { room: Room; reconnected: boolean } {
    if (!isValidPairingCode(code)) throw new Error("Invalid pairing code.");
    if (token.length < 32) throw new Error("Invalid bridge token.");

    const existing = this.rooms.get(code);
    if (existing) {
      if (existing.token !== token) throw new Error("That pairing code is already claimed.");
      existing.agent = agent;
      existing.expiresAt = this.now() + this.options.codeTTLms;
      existing.offline = false;
      return { room: existing, reconnected: true };
    }

    const room: Room = {
      id: randomUUID(),
      code,
      token,
      agent,
      snapshot: null,
      replay: [],
      bridge: null,
      viewers: new Map(),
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
    }
    return undefined;
  }

  attachBridge(room: Room, socket: SocketLike): void {
    room.bridge = socket;
    room.offline = false;
  }

  detachBridge(room: Room): void {
    room.bridge = null;
    room.offline = true;
    room.expiresAt = Math.max(room.expiresAt, this.now() + this.options.resumeGraceMs);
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
    room.viewers.set(token, socket);
    return { room, token };
  }

  removeViewer(room: Room, token: string): void {
    room.viewers.delete(token);
  }

  applySnapshot(room: Room, snapshot: Snapshot): void {
    room.snapshot = snapshot;
    room.replay = room.replay.filter((event) => event.seq > snapshot.seq);
    room.lastSeq = Math.max(room.lastSeq, snapshot.seq);
  }

  pushEvent(room: Room, event: Event): void {
    room.replay.push(event);
    room.lastSeq = Math.max(room.lastSeq, event.seq);
    if (room.replay.length > this.options.maxReplay) {
      room.replay.splice(0, room.replay.length - this.options.maxReplay);
    }
  }

  /** Drop rooms that can never be paired or resumed again. */
  cleanup(): number {
    let removed = 0;
    for (const [code, room] of this.rooms) {
      if (!room.bridge && room.viewers.size === 0 && this.now() > room.expiresAt) {
        this.rooms.delete(code);
        removed += 1;
      }
    }
    return removed;
  }
}
