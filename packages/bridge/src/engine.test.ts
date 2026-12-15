import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import type {
  Adapter,
  AdapterContext,
  BridgeToRelay,
  Capabilities,
  Command,
  CommandResult,
  Event,
  EventProperties,
  FilePart,
  Message,
  ModelInfo,
  PermissionRequest,
  QuestionRequest,
  SendInput,
  Session,
} from "@justconnect/core";
import { BridgeEngine } from "./engine.js";
import type { BridgeConfig } from "./config.js";

/**
 * The engine's only neighbours are the Adapter and the relay WebSocket, so
 * both are faked here: a recording in-memory adapter (the Adapter contract in
 * packages/core/src/adapter.ts) and a minimal ws server that acks
 * bridge.hello and hands commands to the engine exactly like the real relay.
 * No live OpenCode server is involved.
 */

const makeSession = (id: string, over: Partial<Session> = {}): Session => ({
  id,
  title: `Session ${id}`,
  status: "idle",
  createdAt: 1_000,
  updatedAt: 2_000,
  directory: "/work",
  ...over,
});

const makeMessage = (id: string, sessionID: string, text: string): Message => ({
  id,
  sessionID,
  role: "user",
  parts: [{ id: `${id}-part`, type: "text", text }],
  createdAt: 3_000,
});

const makePermission = (id: string, sessionID: string): PermissionRequest => ({
  id,
  sessionID,
  kind: "bash",
  title: "Run a command",
  createdAt: 4_000,
});

const makeQuestion = (id: string, sessionID: string): QuestionRequest => ({
  id,
  sessionID,
  questions: [{ question: "Proceed?", options: [{ label: "Yes", description: "Go ahead" }] }],
  createdAt: 5_000,
});

const allCapabilities: Capabilities = {
  sessions: true,
  history: true,
  permissions: true,
  questions: true,
  attachments: true,
  abort: true,
  models: true,
};

interface FakeAdapterOptions {
  sessions?: Session[];
  models?: ModelInfo[];
  messagesBySession?: Record<string, Message[]>;
  capabilities?: Partial<Capabilities>;
}

class FakeAdapter implements Adapter {
  readonly platform = "fake";
  readonly name = "Fake Agent";
  readonly version = "1.0.0";
  readonly capabilities: Capabilities;

  ctx?: AdapterContext;
  started = 0;
  stopped = 0;

  sessions: Session[];
  readonly models: ModelInfo[];
  readonly messagesBySession: Record<string, Message[]>;
  /** sessionID → remaining forced listMessages failures before succeeding. */
  readonly listMessagesFailures = new Map<string, number>();

  listSessionsCalls = 0;
  listModelsCalls = 0;
  readonly listMessagesCalls: string[] = [];
  readonly createCalls: Array<{ title?: string; directory?: string }> = [];
  readonly archiveCalls: string[] = [];
  readonly restoreCalls: string[] = [];
  readonly sendCalls: SendInput[] = [];
  readonly abortCalls: string[] = [];
  readonly replyPermissionCalls: Array<{ request: PermissionRequest; reply: string }> = [];
  readonly replyQuestionCalls: Array<{ request: QuestionRequest; answers: string[][] }> = [];
  readonly rejectQuestionCalls: QuestionRequest[] = [];

  listSessionsError: unknown;
  createError: unknown;
  archiveError: unknown;
  restoreError: unknown;
  sendError: unknown;

  private createdCount = 0;
  private sentCount = 0;

  constructor(options: FakeAdapterOptions = {}) {
    this.capabilities = { ...allCapabilities, ...options.capabilities };
    this.sessions = options.sessions ?? [makeSession("s1"), makeSession("s2")];
    this.models = options.models ?? [
      { id: "model-a", name: "Model A", provider: "fake-provider" },
      { id: "model-b", name: "Model B", provider: "fake-provider" },
    ];
    this.messagesBySession = options.messagesBySession ?? {
      s1: [makeMessage("hist-s1", "s1", "earlier in s1")],
      s2: [makeMessage("hist-s2", "s2", "earlier in s2")],
    };
  }

  async start(ctx: AdapterContext): Promise<void> {
    this.started += 1;
    this.ctx = ctx;
  }

  async stop(): Promise<void> {
    this.stopped += 1;
  }

  info() {
    return {
      platform: this.platform,
      name: this.name,
      version: this.version,
      capabilities: this.capabilities,
    };
  }

  /** Simulate an adapter-originated event, as a live adapter would emit. */
  emit<K extends Event["type"]>(type: K, properties: EventProperties<K>): void {
    if (!this.ctx) throw new Error("FakeAdapter.start was not called");
    this.ctx.emit(type, properties);
  }

  logViaContext(level: "debug" | "info" | "warn" | "error", message: string, detail?: string): void {
    if (!this.ctx) throw new Error("FakeAdapter.start was not called");
    this.ctx.log(level, message, detail);
  }

  async listSessions(): Promise<Session[]> {
    this.listSessionsCalls += 1;
    if (this.listSessionsError !== undefined) throw this.listSessionsError;
    return [...this.sessions];
  }

  async createSession(input: { title?: string; directory?: string }): Promise<Session> {
    this.createCalls.push({ ...input });
    if (this.createError !== undefined) throw this.createError;
    this.createdCount += 1;
    const session = makeSession(`created-${this.createdCount}`, {
      ...(input.title ? { title: input.title } : {}),
      ...(input.directory ? { directory: input.directory } : {}),
    });
    this.sessions.push(session);
    return session;
  }

  async archiveSession(sessionID: string): Promise<void> {
    this.archiveCalls.push(sessionID);
    if (this.archiveError !== undefined) throw this.archiveError;
    this.sessions = this.sessions.map((s) =>
      s.id === sessionID ? { ...s, archivedAt: s.archivedAt ?? 9_000 } : s,
    );
  }

  async restoreSession(sessionID: string): Promise<Session> {
    this.restoreCalls.push(sessionID);
    if (this.restoreError !== undefined) throw this.restoreError;
    const found = this.sessions.find((s) => s.id === sessionID);
    if (!found) throw new Error(`Session not found: ${sessionID}`);
    const restored = { ...found };
    delete restored.archivedAt;
    this.sessions = this.sessions.map((s) => (s.id === sessionID ? restored : s));
    return restored;
  }

  async listMessages(sessionID: string): Promise<Message[]> {
    this.listMessagesCalls.push(sessionID);
    const failures = this.listMessagesFailures.get(sessionID) ?? 0;
    if (failures > 0) {
      this.listMessagesFailures.set(sessionID, failures - 1);
      throw new Error(`history unavailable for ${sessionID}`);
    }
    return this.messagesBySession[sessionID] ?? [];
  }

  async listModels(): Promise<ModelInfo[]> {
    this.listModelsCalls += 1;
    return [...this.models];
  }

  async sendMessage(input: SendInput): Promise<Message> {
    this.sendCalls.push({ ...input, attachments: [...input.attachments] });
    if (this.sendError !== undefined) throw this.sendError;
    this.sentCount += 1;
    return {
      id: `sent-${this.sentCount}`,
      sessionID: input.sessionID,
      role: "user",
      parts: [{ id: `sent-${this.sentCount}-part`, type: "text", text: input.text }],
      createdAt: 6_000 + this.sentCount,
      ...(input.model ? { model: input.model } : {}),
      ...(input.provider ? { provider: input.provider } : {}),
    };
  }

  async abort(sessionID: string): Promise<void> {
    this.abortCalls.push(sessionID);
  }

  async replyPermission(request: PermissionRequest, reply: string): Promise<void> {
    this.replyPermissionCalls.push({ request, reply });
  }

  async replyQuestion(request: QuestionRequest, answers: string[][]): Promise<void> {
    this.replyQuestionCalls.push({ request, answers });
  }

  async rejectQuestion(request: QuestionRequest): Promise<void> {
    this.rejectQuestionCalls.push(request);
  }
}

/** Minimal relay stand-in: acks bridge.hello, records everything the bridge sends. */
class FakeRelay {
  readonly received: BridgeToRelay[] = [];
  private socket?: WebSocket;
  private readonly waiters = new Set<{
    pred: (envelope: BridgeToRelay) => boolean;
    resolve: (envelope: BridgeToRelay) => void;
    clear: () => void;
  }>();

  constructor(readonly server: WebSocketServer) {
    server.on("connection", (socket) => {
      this.socket = socket;
      socket.on("message", (data) => {
        let envelope: BridgeToRelay;
        try {
          envelope = JSON.parse(data.toString()) as BridgeToRelay;
        } catch {
          return;
        }
        if (envelope.t === "bridge.hello") {
          socket.send(JSON.stringify({
            t: "bridge.ack",
            roomID: "room-1",
            codeExpiresAt: Date.now() + 15 * 60_000,
          }));
        }
        this.push(envelope);
      });
    });
  }

  private push(envelope: BridgeToRelay): void {
    this.received.push(envelope);
    for (const waiter of [...this.waiters]) {
      if (waiter.pred(envelope)) {
        this.waiters.delete(waiter);
        waiter.clear();
        waiter.resolve(envelope);
      }
    }
  }

  waitFor(pred: (envelope: BridgeToRelay) => boolean, label = "envelope", ms = 3_000): Promise<BridgeToRelay> {
    const existing = this.received.find(pred);
    if (existing) return Promise.resolve(existing);
    const promise = new Promise<BridgeToRelay>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(waiter);
        reject(new Error(
          `Timed out waiting for ${label}. Received: ${this.received.map((e) => e.t).join(", ") || "(nothing)"}`,
        ));
      }, ms);
      const waiter = { pred, resolve, clear: () => clearTimeout(timer) };
      this.waiters.add(waiter);
    });
    // Tests always await this, but a teardown-time rejection must not surface
    // as an unhandled rejection from an already-failed test.
    promise.catch(() => undefined);
    return promise;
  }

  sendToBridge(envelope: unknown): void {
    if (!this.socket) throw new Error("Bridge has not connected");
    this.socket.send(JSON.stringify(envelope));
  }

  events(): Event[] {
    return this.received.flatMap((e) => (e.t === "event" ? [e.event] : []));
  }

  eventsOfType<T extends Event["type"]>(type: T): Array<Extract<Event, { type: T }>> {
    return this.events().filter((e): e is Extract<Event, { type: T }> => e.type === type);
  }

  async close(): Promise<void> {
    for (const waiter of this.waiters) waiter.clear();
    this.waiters.clear();
    for (const client of this.server.clients) client.terminate();
    await new Promise<void>((resolve, reject) => {
      this.server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

interface Harness {
  adapter: FakeAdapter;
  engine: BridgeEngine;
  relay: FakeRelay;
  startPromise: Promise<void>;
}

const harnesses: Harness[] = [];
let errorSpy: ReturnType<typeof vi.spyOn>;

const TEST_ENVIRONMENT = { id: "env-test", name: "Testbox", platform: "darwin" };

const configFor = (url: string, options: Record<string, string> = {}): BridgeConfig => ({
  relay: url,
  code: "123456",
  token: "t".repeat(48),
  adapter: "fake",
  options,
  environment: TEST_ENVIRONMENT,
});

async function startFakeRelay(): Promise<{ relay: FakeRelay; url: string }> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No TCP address");
  return { relay: new FakeRelay(server), url: `ws://127.0.0.1:${address.port}/ws` };
}

/** Boot an engine against a fake relay; resolves once the post-ack snapshot arrives. */
async function boot(options: { adapter?: FakeAdapter; configOptions?: Record<string, string> } = {}): Promise<Harness> {
  const { relay, url } = await startFakeRelay();
  const adapter = options.adapter ?? new FakeAdapter();
  const engine = new BridgeEngine({ config: configFor(url, options.configOptions), adapter });
  const startPromise = engine.start();
  startPromise.catch(() => undefined);
  const harness: Harness = { adapter, engine, relay, startPromise };
  harnesses.push(harness);
  await relay.waitFor((e) => e.t === "bridge.hello", "bridge.hello");
  await relay.waitFor((e) => e.t === "snapshot", "snapshot after ack");
  return harness;
}

async function runCommand(harness: Harness, command: Command): Promise<CommandResult> {
  harness.relay.sendToBridge({ t: "command", command });
  const envelope = await harness.relay.waitFor(
    (e) => e.t === "result" && e.result.id === command.id,
    `result for ${command.type}`,
  );
  if (envelope.t !== "result") throw new Error("Expected a result envelope");
  return envelope.result;
}

const okResult = (result: CommandResult, id: string, expected: unknown): void => {
  expect(result).toEqual({ id, ok: true, result: expected });
};

beforeEach(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(async () => {
  for (const harness of harnesses.splice(0).reverse()) {
    await harness.engine.stop().catch(() => undefined);
    // The connect loop must unwind on stop rather than reconnecting forever.
    await Promise.race([
      harness.startPromise.catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ]);
    await harness.relay.close().catch(() => undefined);
  }
  vi.restoreAllMocks();
});

describe("BridgeEngine boot and hydration", () => {
  it("sends bridge.hello with the config identity and adapter info, then a hydrated snapshot on ack", async () => {
    const { adapter, engine, relay } = await boot({ configOptions: { sessionID: "s2" } });

    const hello = relay.received.find((e) => e.t === "bridge.hello");
    expect(hello).toEqual({
      t: "bridge.hello",
      code: "123456",
      token: "t".repeat(48),
      agent: adapter.info(),
      environment: TEST_ENVIRONMENT,
    });
    // Hydration emits the hello event before the socket opens, so it
    // is asserted on engine state rather than the wire here.
    expect(engine.snapshot.environment).toEqual(TEST_ENVIRONMENT);

    const snapshotEnv = relay.received.find((e) => e.t === "snapshot");
    if (!snapshotEnv || snapshotEnv.t !== "snapshot") throw new Error("No snapshot envelope");
    const { snapshot } = snapshotEnv;
    expect(snapshot.agent).toEqual(adapter.info());
    expect(snapshot.models).toEqual(adapter.models);
    expect(snapshot.sessions.map((s) => s.id).sort()).toEqual(["s1", "s2"]);
    expect(snapshot.selectedSessionID).toBe("s2");
    expect(snapshot.environment).toEqual(TEST_ENVIRONMENT);
    expect(snapshot.messages.s2?.map((m) => m.id)).toEqual(["hist-s2"]);
    expect(snapshot.seq).toBeGreaterThan(0);

    expect(adapter.started).toBe(1);
    expect(adapter.listSessionsCalls).toBe(1);
    expect(adapter.listModelsCalls).toBe(1);
    expect(adapter.listMessagesCalls).toEqual(["s2"]);
    // The adapter context sees the same selection the bridge projected.
    expect(adapter.ctx?.selectedSessionID()).toBe("s2");
    expect(engine.snapshot.selectedSessionID).toBe("s2");
  });

  it("selects the first session when no configured session exists, and loads only its history", async () => {
    const { adapter, relay } = await boot({ configOptions: { sessionID: "missing" } });

    // Hydration emits happen before the socket opens, so the hello event itself
    // is not forwarded — its agent/models ride along in the snapshot instead.
    expect(relay.eventsOfType("hello")).toHaveLength(0);
    expect(adapter.listMessagesCalls).toEqual(["s1"]);
    const snapshot = relay.received.flatMap((e) => (e.t === "snapshot" ? [e.snapshot] : []))[0];
    expect(snapshot?.agent).toEqual(adapter.info());
    expect(snapshot?.selectedSessionID).toBe("s1");
    expect(snapshot?.messages.s1?.map((m) => m.id)).toEqual(["hist-s1"]);
    // s2 is known (listed) but its history was never loaded.
    expect(snapshot?.messages.s2).toEqual([]);
  });

  it("starts with no selection and no history when the adapter has no sessions", async () => {
    const adapter = new FakeAdapter({ sessions: [], messagesBySession: {} });
    const { engine } = await boot({ adapter });

    expect(adapter.listMessagesCalls).toEqual([]);
    expect(engine.snapshot.sessions).toEqual([]);
    expect(engine.snapshot.selectedSessionID).toBeUndefined();
  });

  it("skips history entirely when the adapter lacks the history capability", async () => {
    const adapter = new FakeAdapter({ capabilities: { history: false } });
    const { engine } = await boot({ adapter });

    expect(adapter.listMessagesCalls).toEqual([]);
    expect(engine.snapshot.messages.s1 ?? []).toEqual([]);
    expect(engine.snapshot.selectedSessionID).toBe("s1");
  });

  it("forwards adapter-originated events and logs with monotonic seq, updating the snapshot", async () => {
    const { adapter, engine, relay } = await boot();

    adapter.emit("status.change", { sessionID: "s1", status: "busy" });
    adapter.logViaContext("warn", "careful now", "detail");
    const busy = await relay.waitFor(
      (e) => e.t === "event" && e.event.type === "status.change",
      "status.change event",
    );
    const logEvent = await relay.waitFor(
      (e) => e.t === "event" && e.event.type === "log",
      "log event",
    );

    expect(busy.t === "event" && busy.event.type === "status.change" ? busy.event.properties : undefined)
      .toEqual({ sessionID: "s1", status: "busy" });
    expect(logEvent.t === "event" && logEvent.event.type === "log" ? logEvent.event.properties : undefined)
      .toEqual({ level: "warn", message: "careful now", detail: "detail" });

    const seqs = relay.events().map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(engine.snapshot.statuses.s1).toBe("busy");
  });

  it("rejects start when hydration fails, before ever connecting to the relay", async () => {
    const { relay, url } = await startFakeRelay();
    const adapter = new FakeAdapter();
    adapter.listSessionsError = new Error("agent exploded");
    const engine = new BridgeEngine({ config: configFor(url), adapter });
    harnesses.push({ adapter, engine, relay, startPromise: Promise.resolve() });

    await expect(engine.start()).rejects.toThrow("agent exploded");
    expect(adapter.started).toBe(1);
    expect(relay.received).toEqual([]);
  });

  it("stop() stops the adapter and unwinds the connect loop", async () => {
    const { adapter, engine, startPromise } = await boot();

    await engine.stop();
    expect(adapter.stopped).toBe(1);
    await expect(Promise.race([
      startPromise,
      new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("connect loop did not unwind")), 2_000)),
    ])).resolves.toBeUndefined();
  });
});

describe("session commands", () => {
  it("session.list re-lists via the adapter, emits an upsert per session, and returns them", async () => {
    const harness = await boot();
    const { adapter, engine, relay } = harness;
    adapter.sessions.push(makeSession("s3", { title: "Late session" }));

    const result = await runCommand(harness, {
      id: "cmd-list",
      type: "session.list",
      properties: {},
    });

    expect(adapter.listSessionsCalls).toBe(2);
    expect(result.ok).toBe(true);
    expect(result.result).toEqual(adapter.sessions);
    expect(relay.eventsOfType("session.upsert").map((e) => e.properties.session.id)).toContain("s3");
    expect(engine.snapshot.sessions.map((s) => s.id)).toContain("s3");
  });

  it("session.create passes title/directory through, emits upsert, selects and returns the new session", async () => {
    const harness = await boot();
    const { adapter, engine, relay } = harness;

    const result = await runCommand(harness, {
      id: "cmd-create",
      type: "session.create",
      properties: { title: "Brand new", directory: "/other" },
    });

    expect(adapter.createCalls).toEqual([{ title: "Brand new", directory: "/other" }]);
    const created = adapter.sessions.find((s) => s.title === "Brand new");
    expect(created).toBeDefined();
    okResult(result, "cmd-create", created);
    expect(relay.eventsOfType("session.upsert").map((e) => e.properties.session.id)).toContain(created?.id);
    expect(engine.snapshot.selectedSessionID).toBe(created?.id);
    expect(adapter.ctx?.selectedSessionID()).toBe(created?.id);
  });

  it("session.create with empty properties passes an empty object to the adapter", async () => {
    const harness = await boot();

    const result = await runCommand(harness, {
      id: "cmd-create-empty",
      type: "session.create",
      properties: {},
    });

    expect(harness.adapter.createCalls).toEqual([{}]);
    expect(result.ok).toBe(true);
    expect((result.result as Session).id).toBe("created-1");
    expect(harness.engine.snapshot.selectedSessionID).toBe("created-1");
  });

  it("session.select loads history once per session and returns ok", async () => {
    const harness = await boot();
    const { adapter, engine } = harness;
    // Boot already hydrated s1 (the default selection).
    expect(adapter.listMessagesCalls).toEqual(["s1"]);

    okResult(await runCommand(harness, {
      id: "cmd-select-s2",
      type: "session.select",
      properties: { sessionID: "s2" },
    }), "cmd-select-s2", { ok: true });
    expect(adapter.listMessagesCalls).toEqual(["s1", "s2"]);
    expect(engine.snapshot.selectedSessionID).toBe("s2");
    expect(engine.snapshot.messages.s2?.map((m) => m.id)).toEqual(["hist-s2"]);

    // Re-selecting either session must not replay history.
    await runCommand(harness, { id: "cmd-select-s2-again", type: "session.select", properties: { sessionID: "s2" } });
    await runCommand(harness, { id: "cmd-select-s1", type: "session.select", properties: { sessionID: "s1" } });
    expect(adapter.listMessagesCalls).toEqual(["s1", "s2"]);
    expect(engine.snapshot.selectedSessionID).toBe("s1");
  });

  it("session.select still succeeds when history fails, logs a warning, and retries on the next select", async () => {
    const adapter = new FakeAdapter();
    adapter.listMessagesFailures.set("s2", 1);
    const harness = await boot({ adapter });

    const result = await runCommand(harness, {
      id: "cmd-select-flaky",
      type: "session.select",
      properties: { sessionID: "s2" },
    });

    okResult(result, "cmd-select-flaky", { ok: true });
    expect(adapter.listMessagesCalls).toEqual(["s1", "s2"]);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("WARN"),
      expect.stringContaining("Could not load history for s2"),
      expect.any(String),
    );
    expect(harness.engine.snapshot.messages.s2 ?? []).toEqual([]);

    await runCommand(harness, {
      id: "cmd-select-flaky-again",
      type: "session.select",
      properties: { sessionID: "s2" },
    });
    expect(adapter.listMessagesCalls).toEqual(["s1", "s2", "s2"]);
    expect(harness.engine.snapshot.messages.s2?.map((m) => m.id)).toEqual(["hist-s2"]);
  });

  it("session.archive flags a non-selected session as archived and keeps the selection", async () => {
    const harness = await boot();
    const { adapter, engine, relay } = harness;
    expect(engine.snapshot.selectedSessionID).toBe("s1");

    okResult(await runCommand(harness, {
      id: "cmd-archive-s2",
      type: "session.archive",
      properties: { sessionID: "s2" },
    }), "cmd-archive-s2", { ok: true });

    expect(adapter.archiveCalls).toEqual(["s2"]);
    // Archived, not removed: the session stays listable so it can be restored.
    expect(relay.eventsOfType("session.remove")).toEqual([]);
    const upserts = relay.eventsOfType("session.upsert").filter((e) => e.properties.session.id === "s2");
    expect(upserts.at(-1)?.properties.session.archivedAt).toEqual(expect.any(Number));
    expect(engine.snapshot.sessions.map((s) => s.id).sort()).toEqual(["s1", "s2"]);
    expect(engine.snapshot.sessions.find((s) => s.id === "s2")?.archivedAt).toEqual(expect.any(Number));
    expect(engine.snapshot.selectedSessionID).toBe("s1");
  });

  it("session.archive of the selected session falls back to a remaining session", async () => {
    const adapter = new FakeAdapter({ sessions: [makeSession("s1"), makeSession("s2"), makeSession("s3")] });
    const harness = await boot({ adapter });
    const { engine, relay } = harness;
    expect(engine.snapshot.selectedSessionID).toBe("s1");

    okResult(await runCommand(harness, {
      id: "cmd-archive-selected",
      type: "session.archive",
      properties: { sessionID: "s1" },
    }), "cmd-archive-selected", { ok: true });

    expect(relay.eventsOfType("session.remove")).toEqual([]);
    expect(engine.snapshot.sessions.map((s) => s.id).sort()).toEqual(["s1", "s2", "s3"]);
    expect(engine.snapshot.sessions.find((s) => s.id === "s1")?.archivedAt).toEqual(expect.any(Number));
    expect(["s2", "s3"]).toContain(engine.snapshot.selectedSessionID);
  });

  it("session.archive of the only session keeps it archived and clears the selection", async () => {
    const harness = await boot({ adapter: new FakeAdapter({ sessions: [makeSession("s1")] }) });

    await runCommand(harness, {
      id: "cmd-archive-only",
      type: "session.archive",
      properties: { sessionID: "s1" },
    });

    expect(harness.engine.snapshot.sessions).toHaveLength(1);
    expect(harness.engine.snapshot.sessions[0]?.archivedAt).toEqual(expect.any(Number));
    expect(harness.engine.snapshot.selectedSessionID).toBeUndefined();
  });

  it("session.archive propagates adapter errors and leaves state untouched", async () => {
    const harness = await boot();
    harness.adapter.archiveError = new Error("cannot archive");

    const result = await runCommand(harness, {
      id: "cmd-archive-fails",
      type: "session.archive",
      properties: { sessionID: "s1" },
    });

    expect(result).toEqual({ id: "cmd-archive-fails", ok: false, error: "cannot archive" });
    expect(harness.relay.eventsOfType("session.remove")).toEqual([]);
    expect(harness.engine.snapshot.sessions.map((s) => s.id).sort()).toEqual(["s1", "s2"]);
    expect(harness.engine.snapshot.sessions.every((s) => s.archivedAt === undefined)).toBe(true);
    expect(harness.engine.snapshot.selectedSessionID).toBe("s1");
  });

  it("session.restore unarchives a session, emits an upsert, and returns it", async () => {
    const adapter = new FakeAdapter({
      sessions: [makeSession("s1"), makeSession("s2", { archivedAt: 123 })],
    });
    const harness = await boot({ adapter });
    const { engine, relay } = harness;
    expect(engine.snapshot.selectedSessionID).toBe("s1");

    okResult(await runCommand(harness, {
      id: "cmd-restore-s2",
      type: "session.restore",
      properties: { sessionID: "s2" },
    }), "cmd-restore-s2", makeSession("s2"));

    expect(adapter.restoreCalls).toEqual(["s2"]);
    const upserts = relay.eventsOfType("session.upsert").filter((e) => e.properties.session.id === "s2");
    expect(upserts.at(-1)?.properties.session.archivedAt).toBeUndefined();
    expect(engine.snapshot.sessions.find((s) => s.id === "s2")?.archivedAt).toBeUndefined();
    expect(engine.snapshot.selectedSessionID).toBe("s1");
    // Restoring loads history once, like selecting the session would.
    expect(engine.snapshot.messages.s2?.map((m) => m.id)).toEqual(["hist-s2"]);
  });

  it("session.restore after session.archive round-trips a session back to active", async () => {
    const harness = await boot();
    const { engine } = harness;

    await runCommand(harness, {
      id: "cmd-archive-then-restore",
      type: "session.archive",
      properties: { sessionID: "s2" },
    });
    expect(engine.snapshot.sessions.find((s) => s.id === "s2")?.archivedAt).toEqual(expect.any(Number));

    const result = await runCommand(harness, {
      id: "cmd-restore-roundtrip",
      type: "session.restore",
      properties: { sessionID: "s2" },
    });
    expect(result.ok).toBe(true);
    expect((result.result as Session).archivedAt).toBeUndefined();
    expect(engine.snapshot.sessions.find((s) => s.id === "s2")?.archivedAt).toBeUndefined();
  });

  it("session.restore propagates adapter errors and leaves state untouched", async () => {
    const adapter = new FakeAdapter({
      sessions: [makeSession("s1"), makeSession("s2", { archivedAt: 123 })],
    });
    const harness = await boot({ adapter });
    adapter.restoreError = new Error("cannot restore");

    const result = await runCommand(harness, {
      id: "cmd-restore-fails",
      type: "session.restore",
      properties: { sessionID: "s2" },
    });

    expect(result).toEqual({ id: "cmd-restore-fails", ok: false, error: "cannot restore" });
    expect(harness.engine.snapshot.sessions.find((s) => s.id === "s2")?.archivedAt).toBe(123);
    expect(harness.engine.snapshot.selectedSessionID).toBe("s1");
  });
});

describe("message commands", () => {
  it("message.send forwards sessionID/text/attachments/model/provider/directory/language exactly and returns the message", async () => {
    const harness = await boot();
    const { adapter, engine, relay } = harness;
    const attachments: FilePart[] = [
      { id: "att-1", type: "file", mime: "image/png", filename: "shot.png", url: "data:image/png;base64,AAA" },
    ];

    const result = await runCommand(harness, {
      id: "cmd-send-full",
      type: "message.send",
      properties: {
        sessionID: "s2",
        text: "hello there",
        attachments,
        model: "model-x",
        provider: "provider-y",
        directory: "/somewhere",
        language: "wo-SN",
      },
    });

    expect(adapter.sendCalls).toEqual([{
      sessionID: "s2",
      text: "hello there",
      attachments,
      model: "model-x",
      provider: "provider-y",
      directory: "/somewhere",
      language: "wo-SN",
    }]);
    expect(result.ok).toBe(true);
    const message = result.result as Message;
    expect(message).toMatchObject({ id: "sent-1", sessionID: "s2", model: "model-x", provider: "provider-y" });
    // The bridge re-emits the message so clients see it even from silent adapters.
    expect(relay.eventsOfType("message.upsert").map((e) => e.properties.message.id)).toContain("sent-1");
    expect(engine.snapshot.messages.s2?.map((m) => m.id)).toContain("sent-1");
  });

  it("message.send defaults attachments to [] and omits model/provider/directory/language when absent", async () => {
    const harness = await boot();

    await runCommand(harness, {
      id: "cmd-send-minimal",
      type: "message.send",
      properties: { sessionID: "s1", text: "hi" },
    });

    expect(harness.adapter.sendCalls).toHaveLength(1);
    const input = harness.adapter.sendCalls[0]!;
    expect(input).toEqual({ sessionID: "s1", text: "hi", attachments: [] });
    expect(Object.keys(input).sort()).toEqual(["attachments", "sessionID", "text"]);
  });

  it("message.send without sessionID targets the selected session without creating one", async () => {
    const harness = await boot({ configOptions: { sessionID: "s2" } });

    const result = await runCommand(harness, {
      id: "cmd-send-selected",
      type: "message.send",
      properties: { text: "to selected" },
    });

    expect(harness.adapter.createCalls).toEqual([]);
    expect(harness.adapter.sendCalls).toEqual([
      { sessionID: "s2", text: "to selected", attachments: [] },
    ]);
    expect((result.result as Message).sessionID).toBe("s2");
  });

  it("message.send with no session anywhere creates one (with the requested directory), selects it, then sends", async () => {
    const adapter = new FakeAdapter({ sessions: [], messagesBySession: {} });
    const harness = await boot({ adapter });
    const { engine, relay } = harness;

    const result = await runCommand(harness, {
      id: "cmd-send-autocreate",
      type: "message.send",
      properties: { text: "first ever", directory: "/fresh" },
    });

    expect(adapter.createCalls).toEqual([{ directory: "/fresh" }]);
    expect(adapter.sendCalls).toEqual([
      { sessionID: "created-1", text: "first ever", attachments: [], directory: "/fresh" },
    ]);
    expect(result.ok).toBe(true);
    expect((result.result as Message).sessionID).toBe("created-1");
    expect(engine.snapshot.selectedSessionID).toBe("created-1");

    const types = relay.events().map((e) => e.type);
    const upsertIdx = types.indexOf("session.upsert");
    const messageIdx = types.indexOf("message.upsert");
    expect(upsertIdx).toBeGreaterThanOrEqual(0);
    expect(messageIdx).toBeGreaterThan(upsertIdx);
  });

  it("message.abort forwards to the adapter, emits idle status, and returns ok", async () => {
    const harness = await boot();
    const { adapter, engine, relay } = harness;
    adapter.emit("status.change", { sessionID: "s1", status: "busy" });
    await relay.waitFor((e) => e.t === "event" && e.event.type === "status.change", "busy status");
    expect(engine.snapshot.statuses.s1).toBe("busy");

    okResult(await runCommand(harness, {
      id: "cmd-abort",
      type: "message.abort",
      properties: { sessionID: "s1" },
    }), "cmd-abort", { ok: true });

    expect(adapter.abortCalls).toEqual(["s1"]);
    const statuses = relay.eventsOfType("status.change").map((e) => e.properties.status);
    expect(statuses).toEqual(["busy", "idle"]);
    expect(engine.snapshot.statuses.s1).toBe("idle");
  });

  it("message.send adapter errors come back as { ok: false, error } correlated by id, with no message emitted", async () => {
    const harness = await boot();
    harness.adapter.sendError = new Error("agent exploded");

    const result = await runCommand(harness, {
      id: "cmd-send-fails",
      type: "message.send",
      properties: { sessionID: "s1", text: "doomed" },
    });

    expect(result).toEqual({ id: "cmd-send-fails", ok: false, error: "agent exploded" });
    expect(harness.relay.eventsOfType("message.upsert")).toEqual([]);
    expect(harness.engine.snapshot.messages.s1?.map((m) => m.id)).toEqual(["hist-s1"]);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("ERROR"),
      expect.stringContaining("message.send failed"),
      "agent exploded",
    );
  });

  it("non-Error adapter failures are stringified into the error result", async () => {
    const harness = await boot();
    harness.adapter.sendError = "plain string failure";

    const result = await runCommand(harness, {
      id: "cmd-send-string-fails",
      type: "message.send",
      properties: { sessionID: "s1", text: "doomed" },
    });

    expect(result).toEqual({ id: "cmd-send-string-fails", ok: false, error: "plain string failure" });
  });
});

describe("permission and question commands", () => {
  it("permission.reply resolves the stored request, forwards it with the reply, and emits the reply event", async () => {
    const harness = await boot();
    const { adapter, engine, relay } = harness;
    const request = makePermission("perm-1", "s1");
    adapter.emit("permission.ask", { request });
    await relay.waitFor((e) => e.t === "event" && e.event.type === "permission.ask", "permission.ask");
    expect(engine.snapshot.permissions).toEqual([request]);

    okResult(await runCommand(harness, {
      id: "cmd-perm-reply",
      type: "permission.reply",
      properties: { requestID: "perm-1", reply: "once" },
    }), "cmd-perm-reply", { ok: true });

    expect(adapter.replyPermissionCalls).toEqual([{ request, reply: "once" }]);
    expect(relay.eventsOfType("permission.reply").map((e) => e.properties)).toEqual([
      { sessionID: "s1", requestID: "perm-1", reply: "once" },
    ]);
    expect(engine.snapshot.permissions).toEqual([]);
  });

  it("permission.reply for an unknown request errors without touching the adapter", async () => {
    const harness = await boot();

    const result = await runCommand(harness, {
      id: "cmd-perm-missing",
      type: "permission.reply",
      properties: { requestID: "nope", reply: "always" },
    });

    expect(result).toEqual({ id: "cmd-perm-missing", ok: false, error: "Permission request not found." });
    expect(harness.adapter.replyPermissionCalls).toEqual([]);
    expect(harness.relay.eventsOfType("permission.reply")).toEqual([]);
  });

  it("question.reply forwards the stored request with the answers and emits the reply event", async () => {
    const harness = await boot();
    const { adapter, engine, relay } = harness;
    const request = makeQuestion("q-1", "s2");
    adapter.emit("question.ask", { request });
    await relay.waitFor((e) => e.t === "event" && e.event.type === "question.ask", "question.ask");
    expect(engine.snapshot.questions).toEqual([request]);

    const answers = [["Yes"]];
    okResult(await runCommand(harness, {
      id: "cmd-q-reply",
      type: "question.reply",
      properties: { requestID: "q-1", answers },
    }), "cmd-q-reply", { ok: true });

    expect(adapter.replyQuestionCalls).toEqual([{ request, answers }]);
    expect(relay.eventsOfType("question.reply").map((e) => e.properties)).toEqual([
      { sessionID: "s2", requestID: "q-1", answers },
    ]);
    expect(engine.snapshot.questions).toEqual([]);
  });

  it("question.reply for an unknown request errors without touching the adapter", async () => {
    const harness = await boot();

    const result = await runCommand(harness, {
      id: "cmd-q-missing",
      type: "question.reply",
      properties: { requestID: "nope", answers: [["Yes"]] },
    });

    expect(result).toEqual({ id: "cmd-q-missing", ok: false, error: "Question request not found." });
    expect(harness.adapter.replyQuestionCalls).toEqual([]);
    expect(harness.relay.eventsOfType("question.reply")).toEqual([]);
  });

  it("question.reject forwards the stored request and emits the reject event", async () => {
    const harness = await boot();
    const { adapter, engine, relay } = harness;
    const request = makeQuestion("q-2", "s1");
    adapter.emit("question.ask", { request });
    await relay.waitFor((e) => e.t === "event" && e.event.type === "question.ask", "question.ask");

    okResult(await runCommand(harness, {
      id: "cmd-q-reject",
      type: "question.reject",
      properties: { requestID: "q-2" },
    }), "cmd-q-reject", { ok: true });

    expect(adapter.rejectQuestionCalls).toEqual([request]);
    expect(relay.eventsOfType("question.reject").map((e) => e.properties)).toEqual([
      { sessionID: "s1", requestID: "q-2" },
    ]);
    expect(engine.snapshot.questions).toEqual([]);
  });

  it("question.reject for an unknown request errors without touching the adapter", async () => {
    const harness = await boot();

    const result = await runCommand(harness, {
      id: "cmd-q-reject-missing",
      type: "question.reject",
      properties: { requestID: "nope" },
    });

    expect(result).toEqual({ id: "cmd-q-reject-missing", ok: false, error: "Question request not found." });
    expect(harness.adapter.rejectQuestionCalls).toEqual([]);
    expect(harness.relay.eventsOfType("question.reject")).toEqual([]);
  });
});

describe("ping, models.list, and unknown commands", () => {
  it("ping answers pong without touching the adapter", async () => {
    const harness = await boot();

    okResult(await runCommand(harness, {
      id: "cmd-ping",
      type: "ping",
      properties: {},
    }), "cmd-ping", { pong: true });

    // No adapter calls beyond the boot-time hydration.
    expect(harness.adapter.listSessionsCalls).toBe(1);
    expect(harness.adapter.sendCalls).toEqual([]);
  });

  it("models.list returns the hydrated models without re-querying the adapter", async () => {
    const harness = await boot();

    okResult(await runCommand(harness, {
      id: "cmd-models",
      type: "models.list",
      properties: {},
    }), "cmd-models", harness.adapter.models);

    expect(harness.adapter.listModelsCalls).toBe(1);
  });

  it("an unknown command type errors instead of silently succeeding", async () => {
    const harness = await boot();
    const bogus = { id: "cmd-bogus", type: "session.explode", properties: {} } as unknown as Command;

    const result = await runCommand(harness, bogus);

    expect(result.id).toBe("cmd-bogus");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("session.explode");
  });
});
