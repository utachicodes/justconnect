import { describe, expect, it } from "vitest";
import { deriveInbox, inboxAttentionCount } from "./inbox.js";
import { emptyClientState, emptySessionState, type ClientState } from "./state.js";

function stateWith(overrides: Partial<ClientState> = {}): ClientState {
  return {
    ...emptyClientState(),
    sessions: [
      { id: "s1", title: "Fix tests", status: "busy", createdAt: 1, updatedAt: 1 },
      { id: "s2", title: "Docs", status: "idle", createdAt: 2, updatedAt: 2 },
    ],
    ...overrides,
  };
}

describe("deriveInbox", () => {
  it("is empty when nothing needs attention and nothing is working", () => {
    const state = stateWith({
      sessionStates: { s1: emptySessionState(), s2: emptySessionState() },
    });
    expect(deriveInbox(state)).toEqual([]);
    expect(inboxAttentionCount(deriveInbox(state))).toBe(0);
  });

  it("collects permissions, questions and failed sends ahead of working sessions", () => {
    const s1 = {
      ...emptySessionState(),
      status: "busy" as const,
      permissions: [
        { id: "p1", sessionID: "s1", kind: "bash", title: "Run command?", createdAt: 100 },
      ],
      localSendStatus: { m9: { kind: "failed" as const, error: "Bridge is offline." } },
      messages: [
        { id: "m9", sessionID: "s1", role: "user" as const, parts: [], createdAt: 90 },
        { id: "m8", sessionID: "s1", role: "assistant" as const, parts: [], createdAt: 95 },
      ],
    };
    const s2 = {
      ...emptySessionState(),
      questions: [
        {
          id: "q1",
          sessionID: "s2",
          questions: [{ question: "Which branch?", header: "Branch", options: [] }],
          createdAt: 110,
        },
      ],
    };
    const items = deriveInbox(stateWith({ sessionStates: { s1, s2 } }));
    expect(items.map((i) => i.kind)).toEqual(["permission", "question", "failed-send", "working"]);
    expect(items[0]).toMatchObject({ title: "Run command?", sessionTitle: "Fix tests", requestID: "p1", at: 100 });
    expect(items[1]).toMatchObject({ title: "Which branch?", sessionTitle: "Docs", requestID: "q1" });
    expect(items[2]).toMatchObject({ messageID: "m9", error: "Bridge is offline.", at: 90 });
    expect(items[3]).toMatchObject({ sessionID: "s1", at: 95 });
    expect(inboxAttentionCount(items)).toBe(3);
  });

  it("falls back to a kind-based title and sorts same-kind items newest first", () => {
    const s1 = {
      ...emptySessionState(),
      permissions: [
        { id: "p-old", sessionID: "s1", kind: "read", createdAt: 10 },
        { id: "p-new", sessionID: "s1", kind: "write", createdAt: 20 },
      ],
    };
    const items = deriveInbox(stateWith({ sessionStates: { s1 } }));
    expect(items.map((i) => i.requestID)).toEqual(["p-new", "p-old"]);
    expect(items[0]!.title).toBe("Allow write?");
  });
});
