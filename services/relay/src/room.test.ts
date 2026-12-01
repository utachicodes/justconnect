import { describe, expect, it } from "vitest";
import { RoomRegistry, defaultRoomOptions } from "./room.js";
import type { Event } from "@justconnect/protocol";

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
});
