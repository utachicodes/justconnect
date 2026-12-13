import { describe, expect, it } from "vitest";
import {
  partID,
  toMessage,
  toModels,
  toPart,
  toPermission,
  toSession,
  toStatus,
} from "./wire-v2.js";

describe("OpenCode v2 wire mapping", () => {
  it("maps sessions from location and time", () => {
    const session = toSession({
      id: "s1",
      title: "Fix bug",
      location: { directory: "/repo" },
      model: { id: "claude", providerID: "anthropic" },
      time: { created: 100, updated: 200 },
      parentID: "p1",
    });
    expect(session).toMatchObject({
      id: "s1",
      title: "Fix bug",
      directory: "/repo",
      status: "idle",
      createdAt: 100,
      updatedAt: 200,
      parentID: "p1",
      model: "claude",
      provider: "anthropic",
    });
    expect(toSession({ id: "s2", time: { created: 1 } }).title).toBe("Untitled");
  });

  it("maps time.archived to archivedAt and leaves active sessions unflagged", () => {
    const archived = toSession({
      id: "s9", title: "Old", time: { created: 100, updated: 200, archived: 777 },
    });
    expect(archived.archivedAt).toBe(777);
    const active = toSession({ id: "s10", time: { created: 100, updated: 200 } });
    expect(active.archivedAt).toBeUndefined();
  });

  it("maps statuses", () => {
    expect(toStatus({ type: "busy" })).toEqual({ status: "busy" });
    expect(toStatus({ type: "retry", message: "Slow down", attempt: 3, next: 900 })).toEqual({
      status: "retry",
      message: "Slow down",
      attempt: 3,
      next: 900,
    });
    expect(toStatus({ type: "idle" })).toEqual({ status: "idle" });
  });

  it("maps user messages with text and files", () => {
    const message = toMessage({
      id: "m1",
      sessionID: "s1",
      type: "user",
      text: "hello",
      time: { created: 10 },
      files: [{ mime: "image/png", name: "shot.png", data: "AAA=", source: { type: "inline" } }],
    });
    expect(message).toMatchObject({ id: "m1", role: "user", sessionID: "s1", createdAt: 10 });
    expect(message?.parts[0]).toEqual({ id: partID("m1", "text", 0), type: "text", text: "hello" });
    expect(message?.parts[1]).toMatchObject({
      type: "file",
      mime: "image/png",
      filename: "shot.png",
      url: "data:image/png;base64,AAA=",
    });
  });

  it("maps assistant content blocks into parts by ordinal", () => {
    const message = toMessage({
      id: "m2",
      sessionID: "s1",
      type: "assistant",
      agent: "build",
      model: { id: "claude", providerID: "anthropic" },
      time: { created: 20 },
      content: [
        { type: "reasoning", text: "thinking" },
        { type: "text", text: "done" },
        {
          type: "tool",
          id: "call_1",
          name: "shell",
          state: { status: "completed", input: { command: "ls" }, content: [{ type: "text", text: "a.txt" }] },
          time: { created: 21 },
        },
      ],
    });
    expect(message).toMatchObject({ role: "assistant", model: "claude", provider: "anthropic", agent: "build" });
    expect(message?.parts[0]).toEqual({ id: partID("m2", "reasoning", 0), type: "reasoning", text: "thinking" });
    expect(message?.parts[1]).toEqual({ id: partID("m2", "text", 0), type: "text", text: "done" });
    expect(message?.parts[2]).toMatchObject({
      id: "call_1",
      type: "tool",
      tool: "shell",
      callID: "call_1",
      status: "completed",
      input: { command: "ls" },
      output: "a.txt",
    });
  });

  it("maps tool states, including streaming arguments and errors", () => {
    expect(toPart({ id: "c1", type: "tool", name: "shell", state: { status: "streaming", input: '{"comm' } }, "m", 0))
      .toMatchObject({ id: "c1", status: "pending", input: '{"comm' });
    expect(toPart({ id: "c2", type: "tool", name: "shell", state: { status: "running", input: {}, metadata: {} } }, "m", 0))
      .toMatchObject({ status: "running" });
    expect(
      toPart(
        { id: "c3", type: "tool", name: "shell", state: { status: "error", input: {}, error: { type: "x", message: "nope" } } },
        "m",
        0,
      ),
    ).toMatchObject({ status: "error", error: "nope" });
  });

  it("skips message types the transcript does not render", () => {
    expect(toMessage({ id: "m3", sessionID: "s1", type: "agent-switched", time: { created: 1 } })).toBeNull();
    expect(toMessage({ id: "m4", sessionID: "s1", type: "assistant", time: { created: 1 }, content: [] })?.parts).toEqual([]);
  });

  it("fills in the session id for history rows", () => {
    const message = toMessage({ id: "m5", type: "user", text: "hi", time: { created: 1 } }, "s1");
    expect(message).toMatchObject({ id: "m5", sessionID: "s1", role: "user" });
    expect(toMessage({ id: "m6", type: "user", text: "hi" })).toBeNull();
  });

  it("maps permissions, models, and drops disabled models", () => {
    expect(
      toPermission({
        id: "perm1",
        sessionID: "s1",
        action: "bash",
        resources: ["ls*"],
        metadata: { command: "ls" },
        source: { type: "tool", messageID: "m1", id: "call_1" },
      }),
    ).toMatchObject({
      id: "perm1",
      kind: "bash",
      title: "Allow bash?",
      patterns: ["ls*"],
      messageID: "m1",
      callID: "call_1",
    });

    expect(
      toModels([
        { id: "seaglass", modelID: "seaglass-alpha-free", providerID: "opencode", name: "Seaglass", enabled: true },
        { id: "hidden", modelID: "hidden", providerID: "opencode", name: "Hidden", enabled: false },
      ]),
    ).toEqual([{ id: "seaglass-alpha-free", name: "Seaglass", provider: "opencode" }]);
  });
});
