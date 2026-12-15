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

/**
 * Claude Code (`claude -p --output-format stream-json`). One JSON object
 * per line: assistant messages carry text and tool_use blocks, user
 * messages carry tool_result blocks, and a final result line ends the
 * turn (its text duplicates the streamed assistant text, so it is only
 * surfaced on error). Partial-message deltas are mapped too, for users
 * who pass --include-partial-messages via extraArgs.
 */
export const claudePreset: CliPreset = {
  name: "Claude Code",
  command: "claude",
  args: (prompt) => ["-p", prompt, "--output-format", "stream-json", "--verbose"],
  parseMode: "jsonl",
  inputMode: "arg",
  mapJson: (value) => {
    const type = str(value.type);
    if (type === "assistant") {
      const content = obj(value.message).content;
      if (!Array.isArray(content)) return [];
      const deltas: CliDelta[] = [];
      for (const raw of content) {
        const block = obj(raw);
        if (block.type === "text") {
          const text = str(block.text);
          if (text) deltas.push({ kind: "text", text });
        } else if (block.type === "tool_use") {
          const id = str(block.id);
          if (!id) continue;
          const input = obj(block.input);
          const rawTitle = str(input.command) || str(input.description) || str(block.name, "tool");
          deltas.push({
            kind: "tool",
            id,
            tool: str(block.name, "tool"),
            status: "running",
            title: rawTitle.length > 120 ? `${rawTitle.slice(0, 117)}...` : rawTitle,
          });
        }
      }
      return deltas;
    }
    if (type === "user") {
      const content = obj(value.message).content;
      if (!Array.isArray(content)) return [];
      const deltas: CliDelta[] = [];
      for (const raw of content) {
        const block = obj(raw);
        if (block.type !== "tool_result") continue;
        const id = str(block.tool_use_id);
        if (!id) continue;
        const rawContent = block.content;
        const output = typeof rawContent === "string"
          ? rawContent
          : Array.isArray(rawContent)
            ? rawContent.map((part) => str(obj(part).text)).filter(Boolean).join("\n")
            : "";
        deltas.push({
          kind: "tool",
          id,
          tool: "tool_result",
          status: block.is_error === true ? "error" : "completed",
          ...(output ? { output } : {}),
        });
      }
      return deltas;
    }
    if (type === "stream_event") {
      const event = obj(value.event);
      const delta = obj(event.delta);
      if (event.type === "content_block_delta" && delta.type === "text_delta") {
        const text = str(delta.text);
        return text ? [{ kind: "text", text }] : [];
      }
      return [];
    }
    if (type === "result") {
      const subtype = str(value.subtype);
      if (subtype.startsWith("error")) {
        const errors = Array.isArray(value.errors)
          ? value.errors.map((e) => str(e)).filter(Boolean).join("; ")
          : "";
        return [{ kind: "text", text: `\n[error] ${errors || str(value.result, "Claude turn failed")}\n` }];
      }
      return [];
    }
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
  claude: claudePreset,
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
