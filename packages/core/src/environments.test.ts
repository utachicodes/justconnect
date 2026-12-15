import { describe, expect, it } from "vitest";
import {
  groupEnvironments,
  normalizeEnvironment,
  removeSavedEnvironment,
  sortEnvironments,
  upsertSavedEnvironment,
  type SavedEnvironment,
} from "./environments.js";
import { applyEvent, applySnapshot } from "./reducer.js";
import { emptyClientState } from "./state.js";
import type { AgentInfo, EnvironmentInfo, Snapshot } from "@justconnect/protocol";

const envA: EnvironmentInfo = { id: "env-a", name: "Laptop", platform: "darwin" };
const envB: EnvironmentInfo = { id: "env-b", name: "Server", platform: "linux" };

const agentWith = (environment?: EnvironmentInfo): AgentInfo => ({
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
  ...(environment ? { environment } : {}),
});

const saved = (over: Partial<SavedEnvironment>): SavedEnvironment => ({
  environment: envA,
  lastSeenAt: 100,
  ...over,
});

describe("normalizeEnvironment", () => {
  it("keeps well-formed declarations and drops the rest", () => {
    expect(normalizeEnvironment({ id: " x ", name: " Laptop ", platform: " darwin " }))
      .toEqual({ id: "x", name: "Laptop", platform: "darwin" });
    expect(normalizeEnvironment({ id: "", name: "Laptop" })).toBeUndefined();
    expect(normalizeEnvironment({ id: "x" })).toBeUndefined();
    expect(normalizeEnvironment("Laptop")).toBeUndefined();
    expect(normalizeEnvironment(null)).toBeUndefined();
    expect(normalizeEnvironment({ id: "x", name: "L", platform: 7 }))
      .toEqual({ id: "x", name: "L" });
  });
});

describe("saved environments", () => {
  it("upserts by id with the newest entry first", () => {
    const first = upsertSavedEnvironment([], saved({ token: "t1" }));
    const second = upsertSavedEnvironment(first, saved({ environment: envB, lastSeenAt: 200 }));
    expect(second.map((e) => e.environment.id)).toEqual(["env-b", "env-a"]);
    const updated = upsertSavedEnvironment(second, saved({ token: "t2", lastSeenAt: 300 }));
    expect(updated).toHaveLength(2);
    expect(updated[0]).toMatchObject({ token: "t2", lastSeenAt: 300 });
  });

  it("removes by id and sorts online-first then most recent", () => {
    const list = [
      saved({ environment: envB, lastSeenAt: 900 }),
      saved({ lastSeenAt: 100, online: true }),
      saved({ environment: { id: "env-c", name: "Pi" }, lastSeenAt: 500 }),
    ];
    expect(sortEnvironments(list).map((e) => e.environment.id))
      .toEqual(["env-a", "env-b", "env-c"]);
    expect(removeSavedEnvironment(list, "env-b").map((e) => e.environment.id))
      .toEqual(["env-a", "env-c"]);
  });
});

describe("groupEnvironments", () => {
  it("groups rooms by environment id with OR-ed online status", () => {
    const groups = groupEnvironments([
      { environment: envA, online: false },
      { environment: envA, online: true },
      { environment: envB, online: false },
    ]);
    expect(groups).toEqual([
      { environment: envA, online: true, rooms: 2 },
      { environment: envB, online: false, rooms: 1 },
    ]);
  });
});

describe("reducer environment tracking", () => {
  const snapshotWith = (over: Partial<Snapshot>): Snapshot => ({
    seq: 5,
    agent: agentWith(envA),
    models: [],
    sessions: [],
    messages: {},
    permissions: [],
    questions: [],
    statuses: {},
    ...over,
  });

  it("applySnapshot prefers snapshot.environment, falls back to agent's", () => {
    expect(applySnapshot(emptyClientState(), snapshotWith({})).environment).toEqual(envA);
    expect(
      applySnapshot(emptyClientState(), snapshotWith({ environment: envB })).environment,
    ).toEqual(envB);
    const bare = snapshotWith({ agent: agentWith() });
    expect(applySnapshot(emptyClientState(), bare).environment).toBeUndefined();
  });

  it("hello event sets the environment and snapshots carry it back", () => {
    const next = applyEvent(emptyClientState(), {
      seq: 1,
      at: 1,
      type: "hello",
      properties: { agent: agentWith(), models: [], environment: envB },
    });
    expect(next.environment).toEqual(envB);
    expect(next.agent?.environment).toBeUndefined();
  });
});
