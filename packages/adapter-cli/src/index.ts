import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  type Adapter,
  type AdapterContext,
  type AgentInfo,
  type Capabilities,
  type Message,
  type ModelInfo,
  type SendInput,
  type Session,
  type ToolPart,
} from "@justconnect/core";
import { resolvePreset, type CliAdapterOptions, type CliDelta, type CliPreset } from "./presets.js";

const newID = (prefix: string): string => `${prefix}-${randomUUID()}`;

/**
 * Runs any line-oriented coding CLI as a local agent. Sessions are local to
 * the bridge process; history is intentionally not persisted across restarts.
 * Each preset defines how to invoke the CLI and how to map its stdout into
 * normalized text / tool deltas.
 */
export class CliAdapter implements Adapter {
  readonly platform: string;
  readonly name: string;
  readonly capabilities: Capabilities = {
    sessions: true,
    history: false,
    permissions: false,
    questions: false,
    attachments: false,
    abort: true,
    models: false,
  };

  private readonly preset: CliPreset;
  private readonly cwd?: string;
  private readonly sessions = new Map<string, Session>();
  private readonly children = new Map<string, ChildProcess>();
  private ctx?: AdapterContext;

  constructor(options: CliAdapterOptions = {}) {
    this.preset = resolvePreset(options);
    this.cwd = options.cwd;
    this.platform = options.preset ?? "cli";
    this.name = this.preset.name;
  }

  info(): AgentInfo {
    return {
      platform: this.platform,
      name: this.name,
      capabilities: this.capabilities,
      ...(this.cwd ? { workspace: this.cwd } : {}),
    };
  }

  async start(ctx: AdapterContext): Promise<void> {
    this.ctx = ctx;
    ctx.log("info", `CLI adapter ready: ${this.preset.command} (${this.preset.parseMode})`);
  }

  async stop(): Promise<void> {
    for (const child of this.children.values()) child.kill("SIGTERM");
    this.children.clear();
  }

  private makeSession(id: string, directory?: string): Session {
    const now = Date.now();
    return {
      id,
      title: directory ? `${directory.split("/").pop()}` : "New session",
      status: "idle",
      createdAt: now,
      updatedAt: now,
      ...(directory ? { directory } : {}),
    };
  }

  async listSessions(): Promise<Session[]> {
    return [...this.sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async createSession(input: { title?: string; directory?: string }): Promise<Session> {
    const session = this.makeSession(newID("cli"), input.directory);
    if (input.title) session.title = input.title;
    this.sessions.set(session.id, session);
    this.ctx?.emit("session.upsert", { session });
    return session;
  }

  async archiveSession(sessionID: string): Promise<void> {
    // Keep the session (flagged) instead of deleting it, so it can be
    // listed under Archived and restored. In-memory only, like the rest
    // of this adapter's session state.
    const existing = this.sessions.get(sessionID);
    if (!existing) return;
    const session = { ...existing, archivedAt: existing.archivedAt ?? Date.now() };
    this.sessions.set(sessionID, session);
    this.ctx?.emit("session.upsert", { session });
  }

  async restoreSession(sessionID: string): Promise<Session> {
    const existing = this.sessions.get(sessionID);
    if (!existing) {
      throw new Error(
        "This CLI adapter keeps sessions in memory only, and this session is no longer available to restore.",
      );
    }
    const session = { ...existing };
    delete session.archivedAt;
    this.sessions.set(sessionID, session);
    this.ctx?.emit("session.upsert", { session });
    return session;
  }

  async listMessages(): Promise<Message[]> {
    return [];
  }

  async listModels(): Promise<ModelInfo[]> {
    return [];
  }

  async abort(sessionID: string): Promise<void> {
    const child = this.children.get(sessionID);
    if (child) child.kill("SIGTERM");
    this.children.delete(sessionID);
    this.ctx?.emit("status.change", { sessionID, status: "idle" });
  }

  async replyPermission(): Promise<void> {
    throw new Error("This CLI adapter does not support interactive permissions.");
  }

  async replyQuestion(): Promise<void> {
    throw new Error("This CLI adapter does not support interactive questions.");
  }

  async rejectQuestion(): Promise<void> {
    throw new Error("This CLI adapter does not support interactive questions.");
  }

  async sendMessage(input: SendInput): Promise<Message> {
    if (input.attachments.length > 0) {
      this.ctx?.log("warn", "This CLI adapter ignores attachments.");
    }
    if (input.language) {
      this.ctx?.log("warn", "This CLI adapter ignores the reply-language hint.");
    }
    let sessionID = input.sessionID;
    if (!sessionID) {
      const session = await this.createSession({ directory: input.directory });
      sessionID = session.id;
    } else if (!this.sessions.has(sessionID)) {
      const session = this.makeSession(sessionID, input.directory);
      this.sessions.set(sessionID, session);
      this.ctx?.emit("session.upsert", { session });
    }
    const message: Message = {
      id: newID("msg"),
      sessionID,
      role: "user",
      parts: input.text ? [{ id: newID("part"), type: "text", text: input.text }] : [],
      createdAt: Date.now(),
    };
    this.ctx?.emit("message.upsert", { message });
    await this.run(sessionID, input.text);
    return message;
  }

  private run(sessionID: string, prompt: string): Promise<Message> {
    const ctx = this.ctx;
    if (!ctx) throw new Error("Adapter has not been started.");

    const messageID = newID("msg");
    const textPartID = newID("part");
    let fullText = "";
    const toolParts = new Map<string, ToolPart>();

    const parts = (): Message["parts"] => [
      ...(fullText ? [{ id: textPartID, type: "text" as const, text: fullText }] : []),
      ...toolParts.values(),
    ];
    const emitMessage = (): void =>
      ctx.emit("message.upsert", {
        message: {
          id: messageID,
          sessionID,
          role: "assistant",
          parts: parts(),
          createdAt: Date.now(),
        },
      });

    emitMessage();
    ctx.emit("status.change", { sessionID, status: "busy" });

    const child = spawn(this.preset.command, this.preset.args(prompt), {
      cwd: this.cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.children.set(sessionID, child);

    const applyDelta = (delta: CliDelta): void => {
      if (delta.kind === "text") {
        fullText += delta.text;
        ctx.emit("part.delta", {
          sessionID,
          messageID,
          partID: textPartID,
          field: "text",
          delta: delta.text,
        });
        return;
      }
      const existing = toolParts.get(delta.id);
      toolParts.set(delta.id, {
        id: delta.id,
        type: "tool",
        tool: delta.tool,
        status: delta.status,
        ...(delta.title ?? existing?.title ? { title: delta.title ?? existing?.title } : {}),
        ...(delta.output ?? existing?.output ? { output: delta.output ?? existing?.output } : {}),
        ...(delta.error ?? existing?.error ? { error: delta.error ?? existing?.error } : {}),
      });
      ctx.emit("part.upsert", { sessionID, messageID, part: toolParts.get(delta.id)! });
    };

    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        if (this.preset.parseMode === "jsonl") {
          try {
            const value = JSON.parse(line) as Record<string, unknown>;
            for (const delta of this.preset.mapJson?.(value) ?? []) applyDelta(delta);
          } catch {
            ctx.log("debug", "Non-JSON CLI line", line.slice(0, 200));
          }
        } else {
          applyDelta({ kind: "text", text: `${line}\n` });
        }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      ctx.log("debug", `${this.preset.name} stderr`, chunk.slice(0, 500));
    });

    if (this.preset.inputMode === "stdin") child.stdin.write(prompt);
    child.stdin.end();

    return new Promise<Message>((resolve, reject) => {
      child.once("error", (cause) => reject(cause));
      child.once("close", (code, signal) => {
        if (this.children.get(sessionID) === child) this.children.delete(sessionID);
        if (buffer.trim()) {
          // Trailing line without a newline.
          if (this.preset.parseMode === "jsonl") {
            try {
              const value = JSON.parse(buffer.trim()) as Record<string, unknown>;
              for (const delta of this.preset.mapJson?.(value) ?? []) applyDelta(delta);
            } catch {
              ctx.log("debug", "Non-JSON CLI tail", buffer.slice(0, 200));
            }
          } else {
            applyDelta({ kind: "text", text: `${buffer.trim()}\n` });
          }
        }
        emitMessage();
        ctx.emit("status.change", { sessionID, status: "idle" });
        if (code === 0 || signal === "SIGTERM") {
          resolve({
            id: messageID,
            sessionID,
            role: "assistant",
            parts: parts(),
            createdAt: Date.now(),
          });
        } else {
          reject(new Error(`${this.preset.command} exited with code ${code ?? "unknown"}`));
        }
      });
    });
  }
}

export default CliAdapter;
export * from "./presets.js";
