import {
  createBackoff,
  sleep,
  type Adapter,
  type AdapterContext,
  type AgentInfo,
  type Capabilities,
  type Message,
  type ModelInfo,
  type PermissionRequest,
  type QuestionRequest,
  type SendInput,
  type Session,
} from "@justconnect/core";
import {
  toMessage,
  toModels,
  toPart,
  toPermission,
  toQuestion,
  toSession,
  toStatus,
  unwrapEvent,
} from "./wire.js";

type Wire = Record<string, any>;
const text = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const obj = (value: unknown): Wire => (typeof value === "object" && value !== null ? (value as Wire) : {});

export interface OpenCodeAdapterOptions {
  serverURL?: string;
  directory?: string;
}

/**
 * Adapter for the OpenCode server (`opencode serve`). Mirrors the wire
 * contract used by hearnadam/remote-control: REST for commands and an SSE
 * `/global/event` stream for live state.
 */
export class OpenCodeAdapter implements Adapter {
  readonly platform = "opencode";
  readonly name = "OpenCode";
  readonly capabilities: Capabilities = {
    sessions: true,
    history: true,
    permissions: true,
    questions: true,
    attachments: true,
    abort: true,
    models: true,
  };

  private readonly baseURL: string;
  private readonly directory?: string;
  private readonly shutdown = new AbortController();
  private ctx?: AdapterContext;

  constructor(options: OpenCodeAdapterOptions = {}) {
    this.baseURL = (options.serverURL ?? process.env.OPENCODE_SERVER ?? "http://127.0.0.1:4096")
      .replace(/\/+$/, "");
    this.directory = options.directory;
  }

  info(): AgentInfo {
    return {
      platform: this.platform,
      name: this.name,
      capabilities: this.capabilities,
      ...(this.directory ? { workspace: this.directory } : {}),
    };
  }

  async start(ctx: AdapterContext): Promise<void> {
    this.ctx = ctx;
    void this.stream(ctx);
  }

  async stop(): Promise<void> {
    this.shutdown.abort();
  }

  private headers(directory?: string): Record<string, string> {
    const dir = directory ?? this.directory;
    const headers: Record<string, string> = { Accept: "application/json" };
    if (dir) headers["x-opencode-directory"] = dir;
    return headers;
  }

  private async request<T>(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      query?: Record<string, string>;
      directory?: string;
      accept?: string;
    } = {},
  ): Promise<T> {
    const url = new URL(`${this.baseURL}${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      url.searchParams.set(key, value);
    }
    const headers = this.headers(options.directory);
    if (options.accept) headers.Accept = options.accept;
    const response = await fetch(url, {
      method: options.method ?? "GET",
      headers,
      ...(options.body !== undefined
        ? { body: JSON.stringify(options.body), headers: { ...headers, "Content-Type": "application/json" } }
        : {}),
      signal: this.shutdown.signal,
    });
    if (!response.ok) {
      throw new Error(`OpenCode ${options.method ?? "GET"} ${path} → HTTP ${response.status}`);
    }
    if (options.accept === "text/event-stream") return undefined as T;
    return (await response.json()) as T;
  }

  private async stream(ctx: AdapterContext): Promise<void> {
    const backoff = createBackoff({ baseMs: 1000, maxMs: 30_000 });
    while (!this.shutdown.signal.aborted) {
      try {
        const response = await fetch(`${this.baseURL}/global/event`, {
          headers: { ...this.headers(), Accept: "text/event-stream" },
          signal: this.shutdown.signal,
        });
        if (!response.ok) throw new Error(`SSE HTTP ${response.status}`);
        if (!response.body) throw new Error("SSE response had no body");
        backoff.reset();
        ctx.log("info", "OpenCode event stream connected");
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!this.shutdown.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let newline: number;
          while ((newline = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, newline).trim();
            buffer = buffer.slice(newline + 1);
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === "{}") continue;
            try {
              this.handle(ctx, unwrapEvent(JSON.parse(payload) as Wire));
            } catch (cause) {
              ctx.log("warn", "Could not decode OpenCode event", String(cause));
            }
          }
        }
      } catch (cause) {
        if (this.shutdown.signal.aborted) break;
        ctx.log("warn", "OpenCode event stream dropped", String(cause));
      }
      if (this.shutdown.signal.aborted) break;
      await sleep(backoff.next(), this.shutdown.signal).catch(() => undefined);
    }
  }

  private handle(ctx: AdapterContext, event: Wire): void {
    const type = text(event.type);
    const p = obj(event.properties);
    switch (type) {
      case "server.connected":
        ctx.log("info", "OpenCode server connected");
        break;
      case "message.updated":
        ctx.emit("message.upsert", {
          message: toMessage({ info: p.info, parts: [] }),
        });
        break;
      case "message.removed":
        ctx.emit("message.remove", {
          sessionID: text(p.sessionID),
          messageID: text(p.messageID),
        });
        break;
      case "message.part.updated": {
        const part = obj(p.part);
        ctx.emit("part.upsert", {
          sessionID: text(p.sessionID ?? part.sessionID),
          messageID: text(part.messageID),
          part: toPart(part),
        });
        break;
      }
      case "message.part.removed":
        ctx.emit("part.remove", {
          sessionID: text(p.sessionID),
          messageID: text(p.messageID),
          partID: text(p.partID),
        });
        break;
      case "message.part.delta":
        ctx.emit("part.delta", {
          sessionID: text(p.sessionID),
          messageID: text(p.messageID),
          partID: text(p.partID),
          field: text(p.field) === "reasoning" ? "reasoning" : "text",
          delta: text(p.delta),
        });
        break;
      case "permission.asked":
        ctx.emit("permission.ask", { request: toPermission(p) });
        break;
      case "permission.replied":
        ctx.emit("permission.reply", {
          sessionID: text(p.sessionID),
          requestID: text(p.requestID),
          reply: text(p.reply),
        });
        break;
      case "question.asked":
        ctx.emit("question.ask", { request: toQuestion(p) });
        break;
      case "question.replied":
        ctx.emit("question.reply", {
          sessionID: text(p.sessionID),
          requestID: text(p.requestID),
          answers: Array.isArray(p.answers) ? p.answers : [],
        });
        break;
      case "question.rejected":
        ctx.emit("question.reject", {
          sessionID: text(p.sessionID),
          requestID: text(p.requestID),
        });
        break;
      case "session.created":
      case "session.updated":
        ctx.emit("session.upsert", { session: toSession(obj(p.info)) });
        break;
      case "session.deleted":
        ctx.emit("session.remove", { sessionID: text(obj(p.info).id ?? p.sessionID) });
        break;
      case "session.status": {
        const status = toStatus(obj(p.status));
        ctx.emit("status.change", {
          sessionID: text(p.sessionID),
          ...status,
        });
        break;
      }
      case "session.idle":
        ctx.emit("status.change", { sessionID: text(p.sessionID), status: "idle" });
        break;
      case "session.error":
        ctx.emit("error", {
          ...(p.sessionID ? { sessionID: text(p.sessionID) } : {}),
          message: text(obj(p.error).data?.message ?? obj(p.error).name, "Session error"),
        });
        break;
      default:
        ctx.log("debug", `Ignored OpenCode event: ${type || "(unknown)"}`);
    }
  }

  async listSessions(): Promise<Session[]> {
    const sessions = await this.request<Wire[]>("/session");
    return sessions.map(toSession);
  }

  async createSession(input: { title?: string; directory?: string }): Promise<Session> {
    const created = await this.request<Wire>("/session", {
      method: "POST",
      body: { ...(input.title ? { title: input.title } : {}) },
      ...(input.directory ? { directory: input.directory } : {}),
    });
    return toSession(created);
  }

  async archiveSession(sessionID: string): Promise<void> {
    await this.request(`/session/${encodeURIComponent(sessionID)}`, {
      method: "PATCH",
      body: { time: { archived: Date.now() } },
    });
  }

  async listMessages(sessionID: string): Promise<Message[]> {
    const envelopes = await this.request<Wire[]>(`/session/${encodeURIComponent(sessionID)}/message`);
    return envelopes.map(toMessage);
  }

  async listModels(): Promise<ModelInfo[]> {
    return toModels(await this.request<Wire>("/provider"));
  }

  async sendMessage(input: SendInput): Promise<Message> {
    const parts: Wire[] = input.attachments.map((attachment) => ({
      type: "file",
      mime: attachment.mime,
      ...(attachment.filename ? { filename: attachment.filename } : {}),
      url: attachment.url,
    }));
    if (input.text) parts.push({ type: "text", text: input.text });
    const model = input.model && input.provider
      ? { providerID: input.provider, modelID: input.model }
      : undefined;
    const result = await this.request<Wire>(`/session/${encodeURIComponent(input.sessionID)}/message`, {
      method: "POST",
      body: { parts, ...(model ? { model } : {}) },
      ...(input.directory ? { directory: input.directory } : {}),
    });
    return toMessage(result);
  }

  async abort(sessionID: string): Promise<void> {
    await this.request(`/session/${encodeURIComponent(sessionID)}/abort`, { method: "POST" });
  }

  async replyPermission(request: PermissionRequest, reply: string): Promise<void> {
    await this.request(`/permission/${encodeURIComponent(request.id)}/reply`, {
      method: "POST",
      body: { reply },
    });
  }

  async replyQuestion(request: QuestionRequest, answers: string[][]): Promise<void> {
    await this.request(`/question/${encodeURIComponent(request.id)}/reply`, {
      method: "POST",
      body: { answers },
    });
  }

  async rejectQuestion(request: QuestionRequest): Promise<void> {
    await this.request(`/question/${encodeURIComponent(request.id)}/reject`, {
      method: "POST",
      body: {},
    });
  }
}

export default OpenCodeAdapter;
