import { describe, expect, it } from "vitest";
import {
  toMessage,
  toModels,
  toPermission,
  toQuestion,
  toSession,
  toStatus,
  unwrapEvent,
} from "./wire.js";

describe("OpenCode wire mapping", () => {
  it("maps sessions and statuses", () => {
    const session = toSession({
      id: "s1", title: "Fix bug", directory: "/repo", parentID: "p1",
      time: { created: 100, updated: 200 },
    });
    expect(session).toMatchObject({ id: "s1", title: "Fix bug", directory: "/repo", status: "idle" });
    expect(toStatus({ type: "retry", message: "Rate limit", attempt: 2, next: 500 })).toEqual({
      status: "retry", message: "Rate limit", attempt: 2, next: 500,
    });
  });

  it("maps time.archived to archivedAt and leaves active sessions unflagged", () => {
    const archived = toSession({
      id: "s9", title: "Old", time: { created: 100, updated: 200, archived: 555 },
    });
    expect(archived.archivedAt).toBe(555);
    const active = toSession({ id: "s10", time: { created: 100, updated: 200 } });
    expect(active.archivedAt).toBeUndefined();
  });

  it("maps messages and tool parts including state.input", () => {
    const message = toMessage({
      info: {
        id: "m1", sessionID: "s1", role: "assistant", time: { created: 10 },
        model: { providerID: "anthropic", modelID: "claude" },
      },
      parts: [
        { id: "p1", type: "text", text: "hello" },
        {
          id: "p2", type: "tool", tool: "bash", callID: "c1",
          state: { status: "completed", title: "ls", input: { command: "ls" }, output: "a.txt" },
        },
      ],
    });
    expect(message.model).toBe("claude");
    expect(message.provider).toBe("anthropic");
    expect(message.parts[0]).toEqual({ id: "p1", type: "text", text: "hello" });
    expect(message.parts[1]).toMatchObject({
      id: "p2", type: "tool", tool: "bash", status: "completed", title: "ls", output: "a.txt",
    });
    expect((message.parts[1] as { input?: unknown }).input).toEqual({ command: "ls" });
  });

  it("maps permissions, questions, and connected providers", () => {
    expect(toPermission({
      id: "perm1", sessionID: "s1", permission: "bash", patterns: ["ls*"],
      tool: { messageID: "m1", callID: "c1" },
    })).toMatchObject({ id: "perm1", kind: "bash", title: "Allow bash?", messageID: "m1", callID: "c1" });

    const question = toQuestion({
      id: "q1", sessionID: "s1",
      questions: [{ question: "Which?", header: "Pick", options: [{ label: "A", description: "first" }], multiple: true }],
      tool: { messageID: "m1" },
    });
    expect(question.questions[0]?.multiple).toBe(true);
    expect(question.questions[0]?.options[0]?.description).toBe("first");

    const models = toModels({
      all: [{ id: "anthropic", models: { claude: { id: "claude", name: "Claude" } } }, { id: "openai", models: {} }],
      connected: ["anthropic"],
    });
    expect(models).toEqual([{ id: "claude", name: "Claude", provider: "anthropic" }]);
  });

  it("accepts flat and nested SSE payloads", () => {
    expect(unwrapEvent({ type: "session.idle", properties: { sessionID: "s1" } }).type).toBe("session.idle");
    expect(
      unwrapEvent({ payload: { type: "session.idle", properties: { sessionID: "s1" } } }).type,
    ).toBe("session.idle");
  });
});
