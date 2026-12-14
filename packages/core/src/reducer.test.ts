import { describe, expect, it } from "vitest";
import {
  acceptSend,
  addOptimisticMessage,
  applyEvent,
  applySnapshot,
  emptyClientState,
  emptySnapshot,
  isArchivedSession,
  partitionSessions,
  stateForSession,
  toSnapshot,
  type Event,
} from "./index.js";

const event = <T extends Event["type"]>(
  seq: number,
  type: T,
  properties: Extract<Event, { type: T }>["properties"],
): Event => ({ seq, at: seq * 100, type, properties } as Event);

const baseSession = {
  id: "s1",
  title: "Test",
  status: "idle" as const,
  createdAt: 1,
  updatedAt: 1,
};

describe("applyEvent", () => {
  it("upserts messages, parts, and deltas into one projection", () => {
    let state = applyEvent(emptyClientState(), event(1, "session.upsert", { session: baseSession }));
    state = applyEvent(state, event(2, "message.upsert", {
      message: { id: "m1", sessionID: "s1", role: "assistant", parts: [], createdAt: 2 },
    }));
    state = applyEvent(state, event(3, "part.upsert", {
      sessionID: "s1",
      messageID: "m1",
      part: { id: "p1", type: "text", text: "Hel" },
    }));
    state = applyEvent(state, event(4, "part.delta", {
      sessionID: "s1", messageID: "m1", partID: "p1", field: "text", delta: "lo",
    }));

    const view = stateForSession(state, "s1");
    expect(view.messages).toHaveLength(1);
    expect(view.messages[0]?.parts[0]).toMatchObject({ id: "p1", text: "Hello" });
    expect(state.lastSeq).toBe(4);
  });

  it("removes parts and messages without touching other sessions", () => {
    let state = applyEvent(emptyClientState(), event(1, "session.upsert", { session: baseSession }));
    state = applyEvent(state, event(2, "message.upsert", {
      message: {
        id: "m1",
        sessionID: "s1",
        role: "assistant",
        createdAt: 2,
        parts: [
          { id: "p1", type: "text", text: "a" },
          { id: "p2", type: "text", text: "b" },
        ],
      },
    }));
    state = applyEvent(state, event(3, "part.remove", {
      sessionID: "s1", messageID: "m1", partID: "p1",
    }));
    expect(stateForSession(state, "s1").messages[0]?.parts.map((p) => p.id)).toEqual(["p2"]);
    state = applyEvent(state, event(4, "message.remove", { sessionID: "s1", messageID: "m1" }));
    expect(stateForSession(state, "s1").messages).toHaveLength(0);
  });

  it("queues and answers permission requests by id", () => {
    const request = {
      id: "perm1",
      sessionID: "s1",
      kind: "bash",
      createdAt: 3,
    };
    let state = applyEvent(emptyClientState(), event(1, "permission.ask", { request }));
    state = applyEvent(state, event(2, "permission.ask", { request })); // dedupe
    expect(stateForSession(state, "s1").permissions).toHaveLength(1);
    state = applyEvent(state, event(3, "permission.reply", {
      sessionID: "s1", requestID: "perm1", reply: "once",
    }));
    expect(stateForSession(state, "s1").permissions).toHaveLength(0);
  });

  it("routes sessionless errors to the global error channel", () => {
    const state = applyEvent(emptyClientState(), event(1, "error", {
      message: "relay lost", fatal: true,
    }));
    expect(state.globalError).toBe("relay lost");
  });
});

describe("optimistic sends", () => {
  it("keeps the reply-language hint in the pending payload for replay", () => {
    const { state: withLocal, message } = addOptimisticMessage(emptyClientState(), "s1", {
      text: "Salaamalekum",
      language: "wo-SN",
    });
    expect(stateForSession(withLocal, "s1").pendingSends[message.id]?.language).toBe("wo-SN");
  });

  it("swaps a local message for the acknowledged one and clears its payload", () => {
    const { state: withLocal, message } = addOptimisticMessage(emptyClientState(), "s1", {
      text: "hi",
    });
    expect(stateForSession(withLocal, "s1").localSendStatus[message.id]).toEqual({ kind: "queued" });

    const acknowledged = applyEvent(withLocal, event(1, "message.upsert", {
      message: {
        id: "server-1",
        sessionID: "s1",
        role: "user",
        parts: [{ id: "p1", type: "text", text: "hi" }],
        createdAt: 2,
      },
    }));
    // The swap happens on ack via acceptSend (called by the client after the
    // command result). Verify the helper here so both paths stay in sync.
    const final = acceptSend(acknowledged, message.id, {
      id: "server-1",
      sessionID: "s1",
      role: "user",
      parts: [{ id: "p1", type: "text", text: "hi" }],
      createdAt: 2,
    });
    const view = stateForSession(final, "s1");
    expect(view.messages.map((m) => m.id)).toEqual(["server-1"]);
    expect(view.localSendStatus[message.id]).toBeUndefined();
    expect(view.pendingSends[message.id]).toBeUndefined();
  });

  it("does not duplicate a server message that arrived before the ack", () => {
    const { state: withLocal, message } = addOptimisticMessage(emptyClientState(), "s1", {
      text: "hi",
    });
    const acknowledged = applyEvent(withLocal, event(1, "message.upsert", {
      message: {
        id: "server-2",
        sessionID: "s1",
        role: "assistant",
        parts: [{ id: "p2", type: "text", text: "hello" }],
        createdAt: 2,
      },
    }));
    const final = acceptSend(acknowledged, message.id, {
      id: "server-2",
      sessionID: "s1",
      role: "assistant",
      parts: [{ id: "p2", type: "text", text: "hello" }],
      createdAt: 2,
    });
    expect(stateForSession(final, "s1").messages.map((m) => m.id)).toEqual(["server-2"]);
  });
});

describe("archived sessions", () => {
  const archivedSession = { ...baseSession, archivedAt: 42 };

  it("flags archived sessions and partitions active from archived", () => {
    let state = applyEvent(emptyClientState(), event(1, "session.upsert", { session: baseSession }));
    state = applyEvent(state, event(2, "session.upsert", {
      session: { ...baseSession, id: "s2", archivedAt: 42 },
    }));
    expect(state.sessions.map(isArchivedSession)).toEqual([true, false]);
    const { active, archived } = partitionSessions(state.sessions);
    expect(active.map((s) => s.id)).toEqual(["s1"]);
    expect(archived.map((s) => s.id)).toEqual(["s2"]);
    expect(isArchivedSession(baseSession)).toBe(false);
  });

  it("clears the archived flag when a restored session is upserted", () => {
    let state = applyEvent(emptyClientState(), event(1, "session.upsert", { session: archivedSession }));
    expect(isArchivedSession(state.sessions[0]!)).toBe(true);
    state = applyEvent(state, event(2, "session.upsert", { session: baseSession }));
    expect(state.sessions[0]?.archivedAt).toBeUndefined();
    expect(partitionSessions(state.sessions).active.map((s) => s.id)).toEqual(["s1"]);
  });

  it("preserves archivedAt through a snapshot round-trip", () => {
    const bridge = applyEvent(emptyClientState(), event(1, "session.upsert", { session: archivedSession }));
    const viewer = applySnapshot(emptyClientState(), toSnapshot(bridge));
    expect(viewer.sessions[0]?.archivedAt).toBe(42);
    expect(partitionSessions(viewer.sessions).archived.map((s) => s.id)).toEqual(["s1"]);
  });

  it("does not default-select an archived session when an active one exists", () => {
    const snapshot = {
      ...emptySnapshot(),
      seq: 7,
      sessions: [archivedSession, { ...baseSession, id: "s2" }],
    };
    const state = applySnapshot(emptyClientState(), snapshot);
    expect(state.selectedSessionID).toBe("s2");
  });

  it("falls back to an archived session only when every session is archived", () => {
    const snapshot = {
      ...emptySnapshot(),
      seq: 7,
      sessions: [archivedSession],
    };
    const state = applySnapshot(emptyClientState(), snapshot);
    expect(state.selectedSessionID).toBe("s1");
  });
});

describe("snapshot replay", () => {
  it("restores sessions and then applies later events exactly once", () => {
    let bridge = applyEvent(emptyClientState(), event(1, "session.upsert", { session: baseSession }));
    bridge = applyEvent(bridge, event(2, "status.change", {
      sessionID: "s1", status: "busy",
    }));
    const snapshot = toSnapshot(bridge);

    let viewer = applySnapshot(emptyClientState(), snapshot);
    expect(viewer.lastSeq).toBe(2);
    expect(stateForSession(viewer, "s1").status).toBe("busy");

    viewer = applyEvent(viewer, event(3, "status.change", { sessionID: "s1", status: "idle" }));
    expect(viewer.lastSeq).toBe(3);
    expect(stateForSession(viewer, "s1").status).toBe("idle");
  });
});
