import {
  createBackoff,
  replyLanguageInstruction,
  sleep,
  type Adapter,
  type AdapterContext,
  type AgentInfo,
  type Capabilities,
  type Message,
  type ModelInfo,
  type Part,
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
import {
  partID,
  toMessage as toMessageV2,
  toModels as toModelsV2,
  toPermission as toPermissionV2,
  toSession as toSessionV2,
  toStatus as toStatusV2,
} from "./wire-v2.js";
import { resolveServers, type ServerCandidate } from "./service.js";

type Wire = Record<string, unknown>;
const text = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const obj = (value: unknown): Wire => (typeof value === "object" && value !== null ? (value as Wire) : {});
const arr = (value: unknown): Wire[] => (Array.isArray(value) ? (value as Wire[]) : []);
const parseJSON = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

export interface OpenCodeAdapterOptions {
  serverURL?: string;
  directory?: string;
  /**
   * Password printed by `opencode serve`. Optional: the adapter discovers the
   * background service (URL and password) from OpenCode's own state file.
   */
  password?: string;
}

type API = "v1" | "v2";

/** v2 instruction entry this adapter owns on each session. */
const LANGUAGE_ENTRY = "justconnect.reply-language";

/**
 * Adapter for the OpenCode server (`opencode serve`). Speaks both API
 * generations: v1 (`/session`, `/global/event`) and v2 (`/api/session`,
 * `/api/event`, optional HTTP basic auth), picked at start-up.
 */
export class OpenCodeAdapter implements Adapter {
  readonly platform = "opencode";
  readonly name = "OpenCode";
  capabilities: Capabilities = {
    sessions: true,
    history: true,
    permissions: true,
    questions: true,
    attachments: true,
    abort: true,
    models: true,
  };

  private baseURL: string;
  private readonly directory?: string;
  private password?: string;
  private readonly candidates: ServerCandidate[];
  private readonly shutdown = new AbortController();
  private api: API = "v1";
  private ctx?: AdapterContext;
  private readonly assistantMessages = new Set<string>();
  private readonly userMessages = new Set<string>();
  private readonly toolNames = new Map<string, string>();

  constructor(options: OpenCodeAdapterOptions = {}) {
    this.candidates = resolveServers(options);
    this.baseURL = this.candidates[0]!.url;
    this.password = options.password ?? process.env.OPENCODE_SERVER_PASSWORD ?? this.candidates[0]!.password;
    this.directory = options.directory;
  }

  private get prefix(): string {
    return this.api === "v2" ? "/api" : "";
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
    this.api = await this.detectAPI(ctx);
    if (this.api === "v2") {
      // v2 replaced questions with forms, which this adapter does not map yet.
      this.capabilities = { ...this.capabilities, questions: false };
    }
    void this.stream(ctx);
  }

  async stop(): Promise<void> {
    this.shutdown.abort();
  }

  private async detectAPI(ctx: AdapterContext): Promise<API> {
    const problems: string[] = [];
    for (const candidate of this.candidates) {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (candidate.password) {
        headers.Authorization = `Basic ${Buffer.from(`opencode:${candidate.password}`).toString("base64")}`;
      }
      try {
        const info = await fetch(`${candidate.url}/api/info`, {
          headers,
          signal: AbortSignal.timeout(4000),
        });
        if (info.ok) {
          const payload = obj(await info.json());
          this.use(candidate);
          ctx.log("info", `OpenCode ${text(payload.version, "2")} at ${candidate.url}`);
          return "v2";
        }
        if (info.status === 401) {
          problems.push(`${candidate.url} needs a password`);
          continue;
        }
        // Older servers have no /api/info; their /session route answers JSON.
        const legacy = await fetch(`${candidate.url}/session`, {
          headers,
          signal: AbortSignal.timeout(4000),
        });
        const contentType = legacy.headers.get("content-type") ?? "";
        if (legacy.ok && contentType.includes("application/json")) {
          this.use(candidate);
          ctx.log("info", `OpenCode v1 at ${candidate.url}`);
          return "v1";
        }
        problems.push(`${candidate.url} is not an OpenCode API`);
      } catch {
        problems.push(`${candidate.url} unreachable`);
      }
    }
    throw new Error(
      "No OpenCode server found. Start OpenCode first, then run justconnect again.\n" +
        `  tried: ${problems.join(", ")}`,
    );
  }

  private use(candidate: ServerCandidate): void {
    this.baseURL = candidate.url;
    if (candidate.password) this.password = candidate.password;
  }

  private headers(directory?: string): Record<string, string> {
    const dir = directory ?? this.directory;
    const headers: Record<string, string> = { Accept: "application/json" };
    if (dir) headers["x-opencode-directory"] = dir;
    if (this.password) {
      headers.Authorization = `Basic ${Buffer.from(`opencode:${this.password}`).toString("base64")}`;
    }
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
    const url = new URL(`${this.baseURL}${this.prefix}${path}`);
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
    // v2 answers some writes with 204 No Content.
    if (response.status === 204) return undefined as T;
    const payload = await response.text();
    return (payload ? JSON.parse(payload) : undefined) as T;
  }

  private async stream(ctx: AdapterContext): Promise<void> {
    const backoff = createBackoff({ baseMs: 1000, maxMs: 30_000 });
    const path = this.api === "v2" ? "/api/event" : "/global/event";
    while (!this.shutdown.signal.aborted) {
      try {
        const response = await fetch(`${this.baseURL}${path}`, {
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
              const parsed = JSON.parse(payload) as Wire;
              if (this.api === "v2") this.handleV2(ctx, parsed);
              else this.handle(ctx, unwrapEvent(parsed));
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
          message: text(obj(obj(p.error).data).message ?? obj(p.error).name, "Session error"),
        });
        break;
      default:
        ctx.log("debug", `Ignored OpenCode event: ${type || "(unknown)"}`);
    }
  }

  /** Announce an assistant message once, so clients can attach parts to it. */
  private assistant(sessionID: string, messageID: string): void {
    if (!sessionID || !messageID || this.assistantMessages.has(messageID)) return;
    this.assistantMessages.add(messageID);
    this.ctx?.emit("message.upsert", {
      message: {
        id: messageID,
        sessionID,
        role: "assistant",
        parts: [],
        createdAt: Date.now(),
      },
    });
  }

  private async refreshSession(ctx: AdapterContext, sessionID: string): Promise<void> {
    if (!sessionID) return;
    try {
      const response = await this.request<Wire>(`/session/${encodeURIComponent(sessionID)}`);
      ctx.emit("session.upsert", { session: toSessionV2(obj(response.data)) });
    } catch (cause) {
      ctx.log("debug", `Could not refresh session ${sessionID}`, String(cause));
    }
  }

  private handleV2(ctx: AdapterContext, event: Wire): void {
    const type = text(event.type);
    const d = obj(event.data);
    const sessionID = text(d.sessionID);
    const messageID = text(d.assistantMessageID);
    const ordinal = typeof d.ordinal === "number" ? d.ordinal : 0;
    switch (type) {
      case "server.connected":
        ctx.log("info", "OpenCode server connected");
        break;
      case "session.created":
        void this.refreshSession(ctx, text(d.sessionID));
        break;
      case "session.renamed":
        void this.refreshSession(ctx, text(d.sessionID));
        break;
      case "session.archived":
      case "session.unarchived":
        // Re-fetch so the upsert carries the server's archivedAt (or its
        // absence after an unarchive) instead of a locally guessed flag.
        void this.refreshSession(ctx, sessionID);
        break;
      case "session.deleted":
        ctx.emit("session.remove", { sessionID });
        break;
      case "session.status":
        ctx.emit("status.change", { sessionID, ...toStatusV2(obj(d.status)) });
        break;
      case "session.idle":
        ctx.emit("status.change", { sessionID, status: "idle" });
        break;
      case "session.execution.started":
        ctx.emit("status.change", { sessionID, status: "busy" });
        break;
      // A turn ends with execution.succeeded/interrupted/failed; session.idle
      // exists too, but the v2 server only emits it on some transitions.
      case "session.execution.succeeded":
      case "session.execution.interrupted":
        ctx.emit("status.change", { sessionID, status: "idle" });
        break;
      case "session.execution.failed":
        ctx.emit("status.change", { sessionID, status: "idle" });
        ctx.emit("error", {
          ...(sessionID ? { sessionID } : {}),
          message: text(obj(d.error).message, "Session error"),
        });
        break;
      case "session.text.started":
        this.assistant(sessionID, messageID);
        ctx.emit("part.upsert", {
          sessionID,
          messageID,
          part: { id: partID(messageID, "text", ordinal), type: "text", text: "" },
        });
        break;
      case "session.text.delta":
        this.assistant(sessionID, messageID);
        ctx.emit("part.delta", {
          sessionID,
          messageID,
          partID: partID(messageID, "text", ordinal),
          field: "text",
          delta: text(d.delta),
        });
        break;
      case "session.text.ended":
        this.assistant(sessionID, messageID);
        ctx.emit("part.upsert", {
          sessionID,
          messageID,
          part: { id: partID(messageID, "text", ordinal), type: "text", text: text(d.text) },
        });
        break;
      case "session.reasoning.started":
        this.assistant(sessionID, messageID);
        ctx.emit("part.upsert", {
          sessionID,
          messageID,
          part: { id: partID(messageID, "reasoning", ordinal), type: "reasoning", text: "" },
        });
        break;
      case "session.reasoning.delta":
        this.assistant(sessionID, messageID);
        ctx.emit("part.delta", {
          sessionID,
          messageID,
          partID: partID(messageID, "reasoning", ordinal),
          field: "reasoning",
          delta: text(d.delta),
        });
        break;
      case "session.reasoning.ended":
        this.assistant(sessionID, messageID);
        ctx.emit("part.upsert", {
          sessionID,
          messageID,
          part: { id: partID(messageID, "reasoning", ordinal), type: "reasoning", text: text(d.text) },
        });
        break;
      case "session.tool.input.started":
        this.assistant(sessionID, messageID);
        ctx.emit("part.upsert", {
          sessionID,
          messageID,
          part: {
            id: text(d.id),
            type: "tool",
            tool: text(d.name, "tool"),
            callID: text(d.id),
            status: "pending",
          },
        });
        break;
      case "session.tool.input.ended": {
        this.assistant(sessionID, messageID);
        ctx.emit("part.upsert", {
          sessionID,
          messageID,
          part: {
            id: text(d.id),
            type: "tool",
            tool: this.toolNames.get(text(d.id)) ?? "tool",
            callID: text(d.id),
            status: "pending",
            input: parseJSON(text(d.text)),
          },
        });
        break;
      }
      case "session.tool.called":
        this.assistant(sessionID, messageID);
        ctx.emit("part.upsert", {
          sessionID,
          messageID,
          part: {
            id: text(d.id),
            type: "tool",
            tool: this.toolNames.get(text(d.id)) ?? "tool",
            callID: text(d.id),
            status: "running",
            input: d.input,
          },
        });
        break;
      case "session.tool.success": {
        this.assistant(sessionID, messageID);
        const output = arr(d.content)
          .filter((part) => text(part.type) === "text")
          .map((part) => text(part.text))
          .join("\n");
        ctx.emit("part.upsert", {
          sessionID,
          messageID,
          part: {
            id: text(d.id),
            type: "tool",
            tool: this.toolNames.get(text(d.id)) ?? "tool",
            callID: text(d.id),
            status: "completed",
            ...(output ? { output } : {}),
          },
        });
        break;
      }
      case "session.tool.failed":
        this.assistant(sessionID, messageID);
        ctx.emit("part.upsert", {
          sessionID,
          messageID,
          part: {
            id: text(d.id),
            type: "tool",
            tool: this.toolNames.get(text(d.id)) ?? "tool",
            callID: text(d.id),
            status: "error",
            error: text(obj(d.error).message, "Tool failed"),
          },
        });
        break;
      case "session.message.content.updated": {
        // User rows are emitted from inbox events; content updates describe
        // assistant blocks only.
        if (this.userMessages.has(text(d.messageID))) break;
        if (arr(d.content).length === 0) break;
        const message = toMessageV2({ ...d, id: text(d.messageID), sessionID, type: "assistant" });
        if (message) {
          this.assistantMessages.add(message.id);
          ctx.emit("message.upsert", { message });
        }
        break;
      }
      case "session.inbox.enqueued": {
        const item = obj(d.item);
        if (text(item.type) !== "user") break;
        const payload = obj(item.payload);
        const inboxMessageID = text(d.inboxID);
        this.userMessages.add(inboxMessageID);
        const files = arr(payload.files).map((file, index) => {
          const source = obj(file.source);
          return {
            id: partID(inboxMessageID, "file", index),
            type: "file" as const,
            mime: text(file.mime, "application/octet-stream"),
            ...(text(file.name) ? { filename: text(file.name) } : {}),
            url: text(source.uri) || `data:${text(file.mime, "application/octet-stream")};base64,${text(file.data)}`,
          };
        });
        this.ctx?.emit("message.upsert", {
          message: {
            id: inboxMessageID,
            sessionID,
            role: "user",
            parts: [
              ...files,
              ...(text(payload.text)
                ? [{ id: partID(inboxMessageID, "text", 0), type: "text" as const, text: text(payload.text) }]
                : []),
            ],
            createdAt: Date.now(),
          },
        });
        break;
      }
      case "permission.asked":
        ctx.emit("permission.ask", { request: toPermissionV2(d) });
        break;
      case "permission.replied":
        ctx.emit("permission.reply", {
          sessionID,
          requestID: text(d.requestID),
          reply: text(d.reply),
        });
        break;
      case "form.created":
      case "form.replied":
      case "form.cancelled":
        ctx.log("debug", `Ignored OpenCode form event: ${type}`);
        break;
      default:
        ctx.log("debug", `Ignored OpenCode event: ${type || "(unknown)"}`);
    }
    // Remember tool names so later tool events can name the part.
    if (type === "session.tool.input.started") this.toolNames.set(text(d.id), text(d.name, "tool"));
  }

  private query(directory?: string): Record<string, string> {
    const dir = directory ?? this.directory;
    return this.api === "v2" && dir ? { directory: dir } : {};
  }

  async listSessions(): Promise<Session[]> {
    if (this.api === "v2") {
      const response = await this.request<Wire>("/session", { query: this.query() });
      return arr(response.data).map(toSessionV2);
    }
    const sessions = await this.request<Wire[]>("/session");
    return sessions.map(toSession);
  }

  async createSession(input: { title?: string; directory?: string }): Promise<Session> {
    if (this.api === "v2") {
      const directory = input.directory ?? this.directory;
      const response = await this.request<Wire>("/session", {
        method: "POST",
        body: {
          ...(input.title ? { title: input.title } : {}),
          ...(directory ? { location: { directory } } : {}),
        },
      });
      return toSessionV2(obj(response.data));
    }
    const created = await this.request<Wire>("/session", {
      method: "POST",
      body: { ...(input.title ? { title: input.title } : {}) },
      ...(input.directory ? { directory: input.directory } : {}),
    });
    return toSession(created);
  }

  async archiveSession(sessionID: string): Promise<void> {
    if (this.api === "v2") {
      await this.request(`/session/${encodeURIComponent(sessionID)}`, {
        method: "PATCH",
        body: { archived: true },
      });
      return;
    }
    await this.request(`/session/${encodeURIComponent(sessionID)}`, {
      method: "PATCH",
      body: { time: { archived: Date.now() } },
    });
  }

  private async getSession(sessionID: string): Promise<Session> {
    const response = await this.request<Wire>(`/session/${encodeURIComponent(sessionID)}`);
    return this.api === "v2" ? toSessionV2(obj(response.data)) : toSession(response);
  }

  async restoreSession(sessionID: string): Promise<Session> {
    if (this.api === "v2") {
      // Servers with session-archive support accept { archived: false }.
      // Older v2 builds strip unknown PATCH fields and answer 204 without
      // changing anything, so verify the result instead of claiming success.
      await this.request(`/session/${encodeURIComponent(sessionID)}`, {
        method: "PATCH",
        body: { archived: false },
      });
    } else {
      // v1 stores the archive timestamp at time.archived; null clears it.
      await this.request(`/session/${encodeURIComponent(sessionID)}`, {
        method: "PATCH",
        body: { time: { archived: null } },
      });
    }
    const session = await this.getSession(sessionID);
    if (session.archivedAt !== undefined) {
      throw new Error(
        "This OpenCode server version does not support unarchiving sessions. " +
          "Update OpenCode to a build with session archive support, then try again.",
      );
    }
    return session;
  }

  async listMessages(sessionID: string): Promise<Message[]> {
    if (this.api === "v2") {
      const response = await this.request<Wire>(`/session/${encodeURIComponent(sessionID)}/message`);
      // v2 pages newest-first; the transcript is oldest → newest.
      return arr(response.data)
        .reverse()
        .map((message) => toMessageV2(message, sessionID))
        .filter((message): message is Message => message !== null);
    }
    const envelopes = await this.request<Wire[]>(`/session/${encodeURIComponent(sessionID)}/message`);
    return envelopes.map(toMessage);
  }

  async listModels(): Promise<ModelInfo[]> {
    if (this.api === "v2") {
      // The model index for a fresh location can come back empty on the first
      // call while the server warms its provider cache; retry once.
      for (let attempt = 0; ; attempt += 1) {
        const response = await this.request<Wire>("/model", { query: this.query() });
        const models = toModelsV2(arr(response.data));
        if (models.length > 0 || attempt > 0) return models;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    return toModels(await this.request<Wire>("/provider"));
  }

  async sendMessage(input: SendInput): Promise<Message> {
    // The hint travels as an instruction; the user's text is never rewritten.
    const instruction = replyLanguageInstruction(input.language);
    if (input.language && !instruction) {
      this.ctx?.log("warn", "Ignored a malformed reply-language hint.");
    }
    if (this.api === "v2") {
      if (input.model && input.provider) {
        await this.request(`/session/${encodeURIComponent(input.sessionID)}/model`, {
          method: "POST",
          body: { model: { id: input.model, providerID: input.provider } },
        });
      }
      await this.applyReplyLanguage(input.sessionID, instruction);
      const files = input.attachments.map((attachment) => ({
        uri: attachment.url,
        ...(attachment.filename ? { name: attachment.filename } : {}),
        ...(attachment.mime ? { mime: attachment.mime } : {}),
      }));
      const result = await this.request<Wire>(`/session/${encodeURIComponent(input.sessionID)}/prompt`, {
        method: "POST",
        body: { text: input.text, ...(files.length > 0 ? { files } : {}) },
      });
      // The prompt call returns the queued inbox item, not a rendered message.
      const inbox = obj(result.data);
      const id = text(inbox.id) || `local-${Date.now().toString(36)}`;
      this.userMessages.add(id);
      const createdRaw = obj(inbox.time).created;
      const createdAt = typeof createdRaw === "number" ? createdRaw : Date.now();
      const parts: Part[] = [
        ...input.attachments,
        ...(input.text ? [{ id: partID(id, "text", 0), type: "text" as const, text: input.text }] : []),
      ];
      return {
        id,
        sessionID: text(inbox.sessionID) || input.sessionID,
        role: "user",        parts,
        createdAt,
        ...(input.model ? { model: input.model } : {}),
        ...(input.provider ? { provider: input.provider } : {}),
      };
    }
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
      body: { parts, ...(model ? { model } : {}), ...(instruction ? { system: instruction } : {}) },
      ...(input.directory ? { directory: input.directory } : {}),
    });
    return toMessage(result);
  }

  /**
   * v2 keeps instructions on the session, so choosing no language has to remove
   * the entry (a no-op when there is none). A server without the experimental
   * endpoint must still get the message.
   */
  private async applyReplyLanguage(sessionID: string, instruction: string | undefined): Promise<void> {
    const path = `/experimental/session/${encodeURIComponent(sessionID)}/instructions/entries/${LANGUAGE_ENTRY}`;
    try {
      await this.request(
        path,
        instruction ? { method: "PUT", body: { value: instruction } } : { method: "DELETE" },
      );
    } catch (cause) {
      // A 404 while clearing just means the server has no such endpoint. Any
      // other failure leaves the old language in force, so say so.
      const harmless = !instruction && String(cause).endsWith("HTTP 404");
      this.ctx?.log(
        harmless ? "debug" : "warn",
        "Could not update the reply language on this OpenCode server",
        String(cause),
      );
    }
  }

  async abort(sessionID: string): Promise<void> {
    const path = this.api === "v2" ? "interrupt" : "abort";
    await this.request(`/session/${encodeURIComponent(sessionID)}/${path}`, { method: "POST" });
  }

  async replyPermission(request: PermissionRequest, reply: string): Promise<void> {
    if (this.api === "v2") {
      await this.request(
        `/session/${encodeURIComponent(request.sessionID)}/permission/${encodeURIComponent(request.id)}/reply`,
        { method: "POST", body: { decision: reply } },
      );
      return;
    }
    await this.request(`/permission/${encodeURIComponent(request.id)}/reply`, {
      method: "POST",
      body: { reply },
    });
  }

  async replyQuestion(request: QuestionRequest, answers: string[][]): Promise<void> {
    if (this.api === "v2") throw new Error("OpenCode v2 forms are not supported yet.");
    await this.request(`/question/${encodeURIComponent(request.id)}/reply`, {
      method: "POST",
      body: { answers },
    });
  }

  async rejectQuestion(request: QuestionRequest): Promise<void> {
    if (this.api === "v2") throw new Error("OpenCode v2 forms are not supported yet.");
    await this.request(`/question/${encodeURIComponent(request.id)}/reject`, {
      method: "POST",
      body: {},
    });
  }
}

export default OpenCodeAdapter;
