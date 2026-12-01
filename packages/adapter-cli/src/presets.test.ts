import { describe, expect, it } from "vitest";
import { codexPreset, geminiPreset, resolvePreset } from "./presets.js";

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
