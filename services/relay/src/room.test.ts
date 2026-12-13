import { describe, expect, it } from "vitest";
import { RoomRegistry, defaultRoomOptions } from "./room.js";
import type { Event, Snapshot } from "@justconnect/protocol";

const agent = {
  platform: "opencode",
  name: "OpenCode",
  capabilities: {
    sessions: true,
    history: true,
    permissions: true,
    questions: true,
    attachments: true,
    abort: true,
    models: true,
  },
};

const socket = () => ({ send: () => {} });
const token = "a".repeat(48);

const eventAt = (seq: number): Event => ({
  seq,
  at: seq,
  type: "log",
  properties: { level: "info", message: `e${seq}` },
});

const snapshotAt = (seq: number): Snapshot => ({
  seq,
  agent: null,
  models: [],
  sessions: [],
  messages: {},
  permissions: [],
  questions: [],
  statuses: {},
});

describe("RoomRegistry", () => {
  it("claims a code once and rejects a different token", () => {
    const registry = new RoomRegistry();
    const first = registry.registerBridge("123456", token, agent);
    expect(first.reconnected).toBe(false);
    expect(() => registry.registerBridge("123456", "b".repeat(48), agent)).toThrow(/claimed/);
    const second = registry.registerBridge("123456", token, agent);
    expect(second.reconnected).toBe(true);
    expect(second.room.id).toBe(first.room.id);
  });

  it("pairs viewers with a single-use code and resumes by token", () => {
    const registry = new RoomRegistry();
    const { room } = registry.registerBridge("424242", token, agent);
    registry.attachBridge(room, socket());
    const paired = registry.pair("424242", socket());
    expect(paired.token).toHaveLength(48);
    expect(room.viewers.size).toBe(1);
    expect(registry.byViewerToken(paired.token)?.id).toBe(room.id);
    registry.removeViewer(room, paired.token);
    expect(() => registry.resume(paired.token, socket())).toThrow();
  });

  it("replays only events newer than the snapshot", () => {
    const registry = new RoomRegistry();
    const { room } = registry.registerBridge("111111", token, agent);
    const event = (seq: number): Event => ({
      seq,
      at: seq,
      type: "log",
      properties: { level: "info", message: `e${seq}` },
    });
    registry.pushEvent(room, event(1));
    registry.pushEvent(room, event(2));
    registry.applySnapshot(room, {
      seq: 1,
      agent: null,
      models: [],
      sessions: [],
      messages: {},
      permissions: [],
      questions: [],
      statuses: {},
    });
    expect(room.replay.map((e) => e.seq)).toEqual([2]);
    registry.pushEvent(room, event(3));
    expect(room.replay.map((e) => e.seq)).toEqual([2, 3]);
  });

  it("expires codes after the TTL and cleans up dead rooms", () => {
    let now = 1000;
    const registry = new RoomRegistry({ ...defaultRoomOptions, codeTTLms: 100 }, () => now);
    const { room } = registry.registerBridge("222222", token, agent);
    registry.attachBridge(room, socket());
    const paired = registry.pair("222222", socket());
    now += 101;
    expect(() => registry.pair("222222", socket())).toThrow(/expired/);
    registry.detachBridge(room);
    registry.removeViewer(room, paired.token);
    now += defaultRoomOptions.resumeGraceMs + 1;
    expect(registry.cleanup()).toBe(1);
    expect(registry.size).toBe(0);
  });

  it("pushEvent drops events at or below the snapshot seq", () => {
    const registry = new RoomRegistry();
    const { room } = registry.registerBridge("333333", token, agent);
    registry.applySnapshot(room, snapshotAt(5));
    // Replay must only contain events newer than the snapshot, and a stale
    // event must not be re-broadcast live either (pushEvent reports it).
    expect(registry.pushEvent(room, eventAt(5))).toBe(false);
    expect(registry.pushEvent(room, eventAt(4))).toBe(false);
    expect(registry.pushEvent(room, eventAt(6))).toBe(true);
    expect(room.replay.map((e) => e.seq)).toEqual([6]);
  });

  it("pushEvent drops duplicate seqs already buffered for replay", () => {
    const registry = new RoomRegistry();
    const { room } = registry.registerBridge("444444", token, agent);
    expect(registry.pushEvent(room, eventAt(6))).toBe(true);
    expect(registry.pushEvent(room, eventAt(6))).toBe(false);
    expect(registry.pushEvent(room, eventAt(7))).toBe(true);
    expect(room.replay.map((e) => e.seq)).toEqual([6, 7]);
  });

  it("detachViewer keeps a token resumable for the grace window, then lets it lapse", () => {
    let now = 1000;
    const registry = new RoomRegistry({ ...defaultRoomOptions, resumeGraceMs: 1000 }, () => now);
    const { room } = registry.registerBridge("555555", token, agent);
    const first = socket();
    registry.attachBridge(room, socket());
    const paired = registry.pair("555555", first);

    // A disconnect frees the live slot but the token stays resumable.
    expect(registry.detachViewer(room, paired.token, first)).toBe(true);
    expect(room.viewers.size).toBe(0);
    expect(registry.byViewerToken(paired.token)?.id).toBe(room.id);

    const second = socket();
    const resumed = registry.resume(paired.token, second);
    expect(resumed.token).toBe(paired.token);
    expect(room.viewers.get(paired.token)).toBe(second);

    // A late close from the superseded socket must not detach the resumed viewer.
    expect(registry.detachViewer(room, paired.token, first)).toBe(false);
    expect(room.viewers.get(paired.token)).toBe(second);

    // After the grace window a disconnected token can no longer resume.
    expect(registry.detachViewer(room, paired.token, second)).toBe(true);
    now += 1001;
    expect(() => registry.resume(paired.token, socket())).toThrow(/expired/);
    registry.cleanup();
    expect(room.resumableViewers.size).toBe(0);
  });

  it("detachBridge ignores a superseded bridge socket", () => {
    const registry = new RoomRegistry();
    const { room } = registry.registerBridge("666666", token, agent);
    const first = socket();
    const second = socket();
    registry.attachBridge(room, first);
    // Reconnect replaces the socket before the old socket's close arrives.
    registry.attachBridge(room, second);
    expect(registry.detachBridge(room, first)).toBe(false);
    expect(room.bridge).toBe(second);
    expect(room.offline).toBe(false);
    expect(registry.detachBridge(room, second)).toBe(true);
    expect(room.bridge).toBeNull();
    expect(room.offline).toBe(true);
  });

  it("bridge reconnect keeps paired viewers while a fresh snapshot prunes replay", () => {
    const registry = new RoomRegistry();
    const first = registry.registerBridge("777777", token, agent);
    const room = first.room;
    registry.attachBridge(room, socket());
    registry.pair("777777", socket());
    registry.applySnapshot(room, snapshotAt(5));
    registry.pushEvent(room, eventAt(6));
    registry.pushEvent(room, eventAt(7));

    const reconnected = registry.registerBridge("777777", token, agent);
    expect(reconnected.reconnected).toBe(true);
    expect(reconnected.room).toBe(room);
    registry.attachBridge(room, socket());
    expect(room.viewers.size).toBe(1);
    expect(room.snapshot?.seq).toBe(5);
    expect(room.replay.map((e) => e.seq)).toEqual([6, 7]);

    // The fresh snapshot from the reconnected bridge is authoritative:
    // everything it covers is pruned from replay, newer events remain.
    registry.applySnapshot(room, snapshotAt(10));
    expect(room.snapshot?.seq).toBe(10);
    expect(room.replay).toEqual([]);
    registry.pushEvent(room, eventAt(11));
    expect(room.replay.map((e) => e.seq)).toEqual([11]);
  });
});
