import type {
  AgentInfo,
  Capabilities,
  Event,
  FilePart,
  Message,
  ModelInfo,
  PermissionRequest,
  QuestionRequest,
  Session,
} from "@justconnect/protocol";

export type EventProperties<K extends Event["type"]> = Extract<
  Event,
  { type: K }
> extends { properties: infer P }
  ? P
  : never;

export interface AdapterContext {
  /** Emit a normalized event. The bridge assigns seq/at before forwarding. */
  emit<K extends Event["type"]>(type: K, properties: EventProperties<K>): void;
  log(level: "debug" | "info" | "warn" | "error", message: string, detail?: string): void;
  /** Session the user last selected on a paired client, when known. */
  selectedSessionID(): string | null;
}

export interface SendInput {
  sessionID: string;
  text: string;
  attachments: FilePart[];
  model?: string;
  provider?: string;
  directory?: string;
  /**
   * BCP-47 reply-language hint from the client. Adapters that cannot pass
   * an instruction to their agent should ignore it (and say so), never
   * rewrite the user's text.
   */
  language?: string;
}

/**
 * Implement this to add a new agent platform. An adapter owns its process or
 * HTTP connection and translates vendor events into normalized events.
 * It never talks to the relay or to clients directly.
 */
export interface Adapter {
  readonly platform: string;
  readonly name: string;
  readonly version?: string;
  readonly capabilities: Capabilities;

  start(ctx: AdapterContext): Promise<void>;
  stop(): Promise<void>;

  listSessions(): Promise<Session[]>;
  createSession(input: { title?: string; directory?: string }): Promise<Session>;
  archiveSession(sessionID: string): Promise<void>;
  /**
   * Unarchive a session and return it with `archivedAt` cleared. Throw a
   * clear error when the underlying platform cannot restore sessions (the
   * bridge surfaces it as the command result error); never resolve while
   * the session is still archived upstream.
   */
  restoreSession(sessionID: string): Promise<Session>;
  listMessages(sessionID: string): Promise<Message[]>;
  listModels(): Promise<ModelInfo[]>;

  sendMessage(input: SendInput): Promise<Message>;
  abort(sessionID: string): Promise<void>;

  replyPermission(request: PermissionRequest, reply: string): Promise<void>;
  replyQuestion(request: QuestionRequest, answers: string[][]): Promise<void>;
  rejectQuestion(request: QuestionRequest): Promise<void>;

  info(): AgentInfo;
}

export const unsupported = (capability: keyof Capabilities, platform: string): never => {
  throw new Error(`${platform} adapter does not support ${capability}`);
};
