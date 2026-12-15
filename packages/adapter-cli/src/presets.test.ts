import { describe, expect, it } from "vitest";
import { claudePreset, codexPreset, geminiPreset, resolvePreset } from "./presets.js";

describe("CLI presets", () => {
  it("maps Codex JSONL items to text and tool deltas", () => {
    const deltas = codexPreset.mapJson?.({
      type: "item.completed",
      item: {
        id: "item-1", type: "command_execution", status: "completed",
        command: "ls -la", output: "a.txt",
      },
    }) ?? [];
    expect(deltas[0]).toMatchObject({ kind: "tool", id: "item-1", tool: "command_execution", status: "completed" });

    const text = codexPreset.mapJson?.({
      type: "item.completed", item: { id: "item-2", type: "agent_message", text: "done" },
    }) ?? [];
    expect(text).toEqual([{ kind: "text", text: "done\n" }]);
  });

  it("maps Claude stream-json assistant text and tool use", () => {
    expect(claudePreset.args("hello")).toEqual(["-p", "hello", "--output-format", "stream-json", "--verbose"]);
    const deltas = claudePreset.mapJson?.({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Running the tests." },
          { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "npm test" } },
        ],
      },
    }) ?? [];
    expect(deltas).toEqual([
      { kind: "text", text: "Running the tests." },
      { kind: "tool", id: "toolu_1", tool: "Bash", status: "running", title: "npm test" },
    ]);
  });

  it("maps Claude tool results and ignores the duplicate final result text", () => {
    const result = claudePreset.mapJson?.({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "12 passed" }] },
    }) ?? [];
    expect(result).toEqual([{ kind: "tool", id: "toolu_1", tool: "tool_result", status: "completed", output: "12 passed" }]);
    expect(claudePreset.mapJson?.({ type: "result", subtype: "success", result: "done" })).toEqual([]);
    expect(claudePreset.mapJson?.({ type: "system", subtype: "init" })).toEqual([]);
  });

  it("surfaces Claude error results and partial-message deltas", () => {
    expect(
      claudePreset.mapJson?.({ type: "result", subtype: "error_max_turns", errors: ["too many turns"] }),
    ).toEqual([{ kind: "text", text: "\n[error] too many turns\n" }]);
    expect(
      claudePreset.mapJson?.({
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "text_delta", text: "hel" } },
      }),
    ).toEqual([{ kind: "text", text: "hel" }]);
  });

  it("maps Gemini stream-json content", () => {
    expect(geminiPreset.mapJson?.({ type: "content", text: "hi" })).toEqual([{ kind: "text", text: "hi" }]);
  });

  it("resolves custom commands and prompt placeholders", () => {
    const preset = resolvePreset({
      preset: "generic",
      command: "my-agent",
      args: ["run", "--prompt", "{prompt}"],
      parseMode: "jsonl",
    });
    expect(preset.command).toBe("my-agent");
    expect(preset.args("hello")).toEqual(["run", "--prompt", "hello"]);
    expect(preset.parseMode).toBe("jsonl");
  });
});
