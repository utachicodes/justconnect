import WebSocket from "ws";
import {
  applyEvent,
  createBackoff,
  emptyClientState,
  findPermission,
  findQuestion,
  parseEnvelope,
  selectSession,
  sleep,
  toSnapshot,
  type Adapter,
  type BridgeToRelay,
  type ClientState,
  type Command,
  type Event,
  type EventProperties,
} from "@justconnect/core";
import type { BridgeConfig } from "./config.js";

export interface BridgeEngineOptions {
  config: BridgeConfig;
  adapter: Adapter;
}

/**
 * Owns the authoritative projection of the local agent, forwards normalized
 * events to the relay, and executes commands from paired clients.
 */
export class BridgeEngine {
  private state: ClientState = emptyClientState();
  private seq = 0;
  private ws?: WebSocket;
  private stopped = false;
  private readonly backoff = createBackoff({ baseMs: 1000, maxMs: 30_000 });
  private readonly hydratedSessions = new Set<string>();
  private codeRefresh?: ReturnType<typeof setTimeout>;
  private refreshWatchdog?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: BridgeEngineOptions) {}

  get snapshot() {
    return toSnapshot(this.state);
  }

  async start(): Promise<void> {
    const { adapter } = this.options;
    await adapter.start({
      emit: <K extends Event["type"]>(type: K, properties: EventProperties<K>) =>
        this.emit(type, properties),
      log: (level, message, detail) =>
        this.emit("log", { level, message, ...(detail ? { detail } : {}) }),
      selectedSessionID: () => this.state.selectedSessionID,
    });
    await this.hydrate();
    await this.connectLoop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.codeRefresh) clearTimeout(this.codeRefresh);
    if (this.refreshWatchdog) clearTimeout(this.refreshWatchdog);
    this.ws?.close();
    await this.options.adapter.stop();
  }

  private emit<K extends Event["type"]>(type: K, properties: EventProperties<K>): void {
    const event = { seq: ++this.seq, at: Date.now(), type, properties } as Event;
    this.state = applyEvent(this.state, event);
    this.send({ t: "event", event });
  }

  private send(envelope: BridgeToRelay): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(envelope));
  }

  private async hydrate(): Promise<void> {
    const { adapter } = this.options;
    const sessions = await adapter.listSessions();
    for (const session of sessions) this.emit("session.upsert", { session });
    const models = await adapter.listModels();
    this.emit("hello", {
      agent: adapter.info(),
      models,
      environment: this.options.config.environment,
    });
    const selected = sessions.find((session) => session.id === this.options.config.options.sessionID);
    if (selected) this.state = selectSession(this.state, selected.id);
    else {
      const firstActive = sessions.find((session) => session.archivedAt === undefined) ?? sessions[0];
      if (firstActive) this.state = selectSession(this.state, firstActive.id);
    }
    await this.loadHistory(this.state.selectedSessionID);
  }

  /** Replay a session's transcript once; later updates arrive as events. */
  private async loadHistory(sessionID: string | null): Promise<void> {
    const { adapter } = this.options;
    if (!sessionID || this.hydratedSessions.has(sessionID)) return;
    if (!adapter.capabilities.history) return;
    this.hydratedSessions.add(sessionID);
    try {
      for (const message of await adapter.listMessages(sessionID)) {
        this.emit("message.upsert", { message });
      }
    } catch (cause) {
      this.hydratedSessions.delete(sessionID);
      this.log("warn", `Could not load history for ${sessionID}`, String(cause));
    }
  }

  private async connectLoop(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.connectOnce();
        this.backoff.reset();
        this.log("info", "Relay connection closed; reconnecting");
      } catch (cause) {
        if (this.stopped) return;
        this.log("warn", "Relay connection failed", String(cause));
      }
      if (this.stopped) return;
      await sleep(this.backoff.next()).catch(() => undefined);
    }
  }

  private log(level: "debug" | "info" | "warn" | "error", message: string, detail?: string): void {
    const prefix = `[justconnect] ${level.toUpperCase()}`;
    if (detail) console.error(prefix, message, detail);
    else console.error(prefix, message);
  }

  private connectOnce(): Promise<void> {
    const { config } = this.options;
    const ws = new WebSocket(config.relay);
    this.ws = ws;
    let lastPong = Date.now();

    return new Promise<void>((resolve) => {
      const handshake = setTimeout(() => {
        this.log("warn", "Relay handshake timed out");
        ws.terminate();
      }, 10_000);

      ws.on("open", () => {
        ws.send(
          JSON.stringify({
            t: "bridge.hello",
            code: config.code,
            token: config.token,
            agent: this.options.adapter.info(),
            environment: config.environment,
          }),
        );
      });

      ws.on("message", (data) => {
        const envelope = parseEnvelope(data.toString());
        if (!envelope) return;
        switch (envelope.t) {
          case "bridge.ack":
            clearTimeout(handshake);
            if (this.refreshWatchdog) clearTimeout(this.refreshWatchdog);
            this.backoff.reset();
            this.send({ t: "snapshot", snapshot: toSnapshot(this.state) });
            this.scheduleCodeRefresh(envelope.codeExpiresAt);
            console.log(`[justconnect] connected · code ${config.code}`);
            break;
          case "command":
            void this.handleCommand(envelope.command);
            break;
          case "bridge.pong":
            lastPong = Date.now();
            break;
          case "error":
            this.log("warn", "Relay error", envelope.message);
            break;
          default:
            break;
        }
      });

      const heartbeat = setInterval(() => {
        if (Date.now() - lastPong > 60_000) ws.terminate();
        else if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "ping", at: Date.now() }));
      }, 25_000);

      const finish = () => {
        clearTimeout(handshake);
        clearInterval(heartbeat);
        if (this.codeRefresh) clearTimeout(this.codeRefresh);
        if (this.refreshWatchdog) clearTimeout(this.refreshWatchdog);
        if (this.ws === ws) this.ws = undefined;
        resolve();
      };
      ws.on("close", finish);
      ws.on("error", () => undefined);
    });
  }

  /**
   * Pairing codes expire after 15 minutes, which is useless for a bridge that
   * runs all day. Re-announce shortly before expiry so the printed code stays
   * valid for as long as the process is alive.
   */
  private scheduleCodeRefresh(expiresAt: number): void {
    if (this.codeRefresh) clearTimeout(this.codeRefresh);
    const delay = Math.max(15_000, expiresAt - Date.now() - 60_000);
    this.codeRefresh = setTimeout(() => {
      const { config } = this.options;
      this.send({
        t: "bridge.hello",
        code: config.code,
        token: config.token,
        agent: this.options.adapter.info(),
        environment: config.environment,
      });
      // Relays older than this feature ignore a hello from a connected
      // bridge. A reconnect re-registers the room and extends the code too,
      // so fall back to that when no acknowledgement arrives.
      if (this.refreshWatchdog) clearTimeout(this.refreshWatchdog);
      this.refreshWatchdog = setTimeout(() => this.ws?.terminate(), 10_000);
      this.refreshWatchdog.unref?.();
    }, delay);
    this.codeRefresh.unref?.();
  }

  private async handleCommand(command: Command): Promise<void> {
    try {
      const result = await this.dispatch(command);
      this.send({ t: "result", result: { id: command.id, ok: true, result } });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      this.log("error", `Command ${command.type} failed`, message);
      this.send({ t: "result", result: { id: command.id, ok: false, error: message } });
    }
  }

  private async dispatch(command: Command): Promise<unknown> {
    const { adapter } = this.options;
    // The switch dispatches on `type`, so `command.properties` is narrowed to
    // that command's property shape in each branch.
    switch (command.type) {
      case "session.list": {
        const sessions = await adapter.listSessions();
        for (const session of sessions) this.emit("session.upsert", { session });
        return sessions;
      }
      case "session.create": {
        const p = command.properties;
        const session = await adapter.createSession(p);
        this.emit("session.upsert", { session });
        this.state = selectSession(this.state, session.id);
        return session;
      }
      case "session.archive": {
        const p = command.properties;
        // Capture before emitting: the archived upsert below must not lose
        // track of a selection pointing at the archived session.
        const wasSelected = this.state.selectedSessionID === p.sessionID;
        await adapter.archiveSession(p.sessionID);
        // Archived sessions stay in the projection (flagged, not removed) so
        // clients can list and restore them. The adapter may already have
        // emitted its own upsert; the reducer upserts by id, so this is safe.
        const existing = this.state.sessions.find((s) => s.id === p.sessionID);
        if (existing) {
          this.emit("session.upsert", {
            session: { ...existing, archivedAt: existing.archivedAt ?? Date.now() },
          });
        } else {
          this.emit("session.remove", { sessionID: p.sessionID });
        }
        if (wasSelected) {
          const next = this.state.sessions.find(
            (s) => s.id !== p.sessionID && s.archivedAt === undefined,
          );
          this.state = selectSession(this.state, next?.id ?? null);
        }
        return { ok: true };
      }
      case "session.restore": {
        const p = command.properties;
        const restored = await adapter.restoreSession(p.sessionID);
        const session = { ...restored };
        delete session.archivedAt;
        this.emit("session.upsert", { session });
        await this.loadHistory(session.id);
        return session;
      }
      case "session.select": {
        const p = command.properties;
        this.state = selectSession(this.state, p.sessionID);
        await this.loadHistory(p.sessionID);
        return { ok: true };
      }
      case "message.send": {
        const p = command.properties;
        let sessionID = p.sessionID ?? this.state.selectedSessionID ?? undefined;
        if (!sessionID) {
          const session = await adapter.createSession({ directory: p.directory });
          sessionID = session.id;
          this.emit("session.upsert", { session });
          this.state = selectSession(this.state, session.id);
        }
        const message = await adapter.sendMessage({
          sessionID,
          text: p.text,
          attachments: p.attachments ?? [],
          ...(p.model ? { model: p.model } : {}),
          ...(p.provider ? { provider: p.provider } : {}),
          ...(p.directory ? { directory: p.directory } : {}),
          ...(p.language ? { language: p.language } : {}),
        });
        // Adapters usually emit this themselves; the reducer dedupes by id, so
        // emitting again guarantees the client gets it even for silent CLIs.
        this.emit("message.upsert", { message });
        return message;
      }
      case "message.abort": {
        const p = command.properties;
        await adapter.abort(p.sessionID);
        this.emit("status.change", { sessionID: p.sessionID, status: "idle" });
        return { ok: true };
      }
      case "permission.reply": {
        const p = command.properties;
        const found = findPermission(this.state, p.requestID);
        if (!found) throw new Error("Permission request not found.");
        await adapter.replyPermission(found.request, p.reply);
        this.emit("permission.reply", {
          sessionID: found.sessionID,
          requestID: p.requestID,
          reply: p.reply,
        });
        return { ok: true };
      }
      case "question.reply": {
        const p = command.properties;
        const found = findQuestion(this.state, p.requestID);
        if (!found) throw new Error("Question request not found.");
        await adapter.replyQuestion(found.request, p.answers);
        this.emit("question.reply", {
          sessionID: found.sessionID,
          requestID: p.requestID,
          answers: p.answers,
        });
        return { ok: true };
      }
      case "question.reject": {
        const p = command.properties;
        const found = findQuestion(this.state, p.requestID);
        if (!found) throw new Error("Question request not found.");
        await adapter.rejectQuestion(found.request);
        this.emit("question.reject", { sessionID: found.sessionID, requestID: p.requestID });
        return { ok: true };
      }
      case "models.list":
        return this.state.models;
      case "ping":
        return { pong: true };
      default: {
        // Exhaustive over the Command union; frames arrive as unvalidated
        // JSON, so an unknown type must fail loudly instead of reporting ok.
        const type = (command as unknown as { type: string }).type;
        throw new Error(`Unknown command type: ${type}.`);
      }
    }
  }
}
