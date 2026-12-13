import type { PartStatus } from "@justconnect/core";

export type ParseMode = "jsonl" | "text";

export interface CliToolDelta {
  kind: "tool";
  id: string;
  tool: string;
  status: PartStatus;
  title?: string;
  output?: string;
  error?: string;
}

export type CliDelta = { kind: "text"; text: string } | CliToolDelta;

export interface CliPreset {
  name: string;
  command: string;
  args: (prompt: string) => string[];
  parseMode: ParseMode;
  /** Some CLIs read the prompt from stdin instead of argv. */
  inputMode: "arg" | "stdin";
  mapJson?: (value: Record<string, unknown>) => CliDelta[];
  extraArgs?: string[];
}

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const obj = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

function toolDelta(item: Record<string, unknown>): CliToolDelta[] {
  const id = str(item.id ?? item.callID ?? item.tool_call_id);
  if (!id) return [];
  const rawStatus = str(item.status, "in_progress");
  const status: PartStatus =
    rawStatus === "completed" || rawStatus === "ok"
      ? "completed"
      : rawStatus === "failed" || rawStatus === "error"
        ? "error"
        : "running";
  const delta: CliToolDelta = {
    kind: "tool",
    id,
    tool: str(item.type ?? item.name ?? item.command, "tool"),
    status,
  };
  const title = str(item.title ?? item.command ?? item.description);
  if (title) delta.title = title;
  const output = str(item.output ?? item.result ?? item.message);
  if (output) delta.output = output;
  return [delta];
}

/**
 * Codex CLI (`codex exec --json`). It prints one JSON object per line; the
 * exact item shapes vary by version, so unknown items are logged and skipped.
 */
export const codexPreset: CliPreset = {
  name: "Codex CLI",
  command: "codex",
  args: (prompt) => ["exec", "--json", "--skip-git-repo-check", prompt],
  parseMode: "jsonl",
  inputMode: "arg",
  mapJson: (value) => {
    const type = str(value.type);
    const item = obj(value.item);
    if (type === "item.completed" || type === "item.updated") {
      const itemType = str(item.type);
      if (itemType === "agent_message" || itemType === "assistant") {
        const content = str(item.text ?? item.content);
        return content ? [{ kind: "text", text: `${content}\n` }] : [];
      }
      if (itemType === "command_execution" || itemType === "tool_call") return toolDelta(item);
    }
    if (type === "turn.failed") {
      return [{ kind: "text", text: `\n[error] ${str(obj(value.error).message, "Codex turn failed")}\n` }];
    }
    return [];
  },
};

/** Aider prints plain text; use `--yes` in extraArgs for unattended runs. */
export const aiderPreset: CliPreset = {
  name: "Aider",
  command: "aider",
  args: (prompt) => ["--no-auto-commits", "--message", prompt],
  parseMode: "text",
  inputMode: "arg",
};

/** Gemini CLI's stream-json mode emits newline-delimited JSON objects. */
export const geminiPreset: CliPreset = {
  name: "Gemini CLI",
  command: "gemini",
  args: (prompt) => ["--prompt", prompt, "--output-format", "stream-json"],
  parseMode: "jsonl",
  inputMode: "arg",
  mapJson: (value) => {
    const type = str(value.type);
    if (type === "content" || type === "assistant" || type === "text") {
      const content = str(value.text ?? value.content ?? value.delta);
      return content ? [{ kind: "text", text: content }] : [];
    }
    if (type === "tool_call" || type === "tool_result") return toolDelta(obj(value.tool ?? value));
    return [];
  },
};

/** Fallback: any CLI that prints plain text to stdout. */
export const genericPreset: CliPreset = {
  name: "Generic CLI",
  command: "cat",
  args: () => [],
  parseMode: "text",
  inputMode: "stdin",
};

export const presets: Record<string, CliPreset> = {
  codex: codexPreset,
  aider: aiderPreset,
  gemini: geminiPreset,
  generic: genericPreset,
};

export interface CliAdapterOptions {
  preset?: keyof typeof presets;
  command?: string;
  args?: string[];
  cwd?: string;
  parseMode?: ParseMode;
  inputMode?: "arg" | "stdin";
}

export function resolvePreset(options: CliAdapterOptions): CliPreset {
  const base = presets[options.preset ?? "generic"] ?? genericPreset;
  return {
    ...base,
    ...(options.command ? { command: options.command } : {}),
    ...(options.args
      ? { args: (prompt: string) => options.args!.map((arg) => arg.replace("{prompt}", prompt)) }
      : {}),
    ...(options.parseMode ? { parseMode: options.parseMode } : {}),
    ...(options.inputMode ? { inputMode: options.inputMode } : {}),
  };
}
