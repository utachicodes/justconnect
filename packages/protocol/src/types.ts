/**
 * Platform-neutral domain model for justconnect.
 *
 * Every agent platform (OpenCode, Codex CLI, Aider, Gemini CLI, …) is mapped
 * onto these shapes by an adapter. The bridge, relay, and clients never see
 * vendor-specific wire formats.
 *
 * The design deliberately mirrors the parts of `hearnadam/remote-control`
 * that worked well: messages are mutable projections addressed by id (parts
 * are upserted/delta'd/removed, not appended), and sessions carry their own
 * status rather than overloading connection state.
 */

export type Role = "user" | "assistant" | "system";
export type SessionStatus = "idle" | "busy" | "retry" | "error";
export type PartStatus = "pending" | "running" | "completed" | "error";

export interface BasePart {
  id: string;
}

export interface TextPart extends BasePart {
  type: "text";
  text: string;
}

export interface ReasoningPart extends BasePart {
  type: "reasoning";
  text: string;
}

export interface ToolPart extends BasePart {
  type: "tool";
  tool: string;
  callID?: string;
  status: PartStatus;
  title?: string;
  input?: unknown;
  output?: string;
  error?: string;
}

/** `url` is a data URL (`data:<mime>;base64,...`) or an http(s) URL. */
export interface FilePart extends BasePart {
  type: "file";
  mime: string;
  filename?: string;
  url: string;
}

export interface ErrorPart extends BasePart {
  type: "error";
  message: string;
  code?: string;
}

export type Part = TextPart | ReasoningPart | ToolPart | FilePart | ErrorPart;
export type PartType = Part["type"];

export interface Message {
  id: string;
  sessionID: string;
  role: Role;
  parts: Part[];
  createdAt: number;
  model?: string;
  provider?: string;
  agent?: string;
  /** Local optimistic message, not yet acknowledged by the agent. */
  local?: boolean;
}

export interface Session {
  id: string;
  title: string;
  directory?: string;
  status: SessionStatus;
  createdAt: number;
  updatedAt: number;
  parentID?: string;
  model?: string;
  provider?: string;
  /** Epoch ms when the session was archived; absent means the session is active. */
  archivedAt?: number;
}

export interface PermissionRequest {
  id: string;
  sessionID: string;
  kind: string;
  title?: string;
  patterns?: string[];
  metadata?: Record<string, unknown>;
  messageID?: string;
  callID?: string;
  createdAt: number;
}

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface Question {
  question: string;
  header: string;
  options: QuestionOption[];
  multiple?: boolean;
  custom?: boolean;
}

export interface QuestionRequest {
  id: string;
  sessionID: string;
  questions: Question[];
  createdAt: number;
  tool?: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
}

export interface Capabilities {
  sessions: boolean;
  history: boolean;
  permissions: boolean;
  questions: boolean;
  attachments: boolean;
  abort: boolean;
  models: boolean;
}

export interface AgentInfo {
  platform: string;
  name: string;
  version?: string;
  workspace?: string;
  capabilities: Capabilities;
  /** The machine/environment this bridge runs in, when it declares one. */
  environment?: EnvironmentInfo;
}

/**
 * A named bridge endpoint — one machine running one bridge. A viewer may
 * pair with several environments over time and switch between them; the
 * relay room is one environment instance. Ids are opaque and stable per
 * bridge identity (persisted by the bridge), never derived from secrets.
 */
export interface EnvironmentInfo {
  id: string;
  name: string;
  /** OS platform label reported by the bridge, e.g. "darwin" or "linux". */
  platform?: string;
}

/** Authoritative state, replayed to a client when it pairs or resumes. */
export interface Snapshot {
  seq: number;
  agent: AgentInfo | null;
  models: ModelInfo[];
  sessions: Session[];
  /** Keyed by session id, oldest → newest. */
  messages: Record<string, Message[]>;
  permissions: PermissionRequest[];
  questions: QuestionRequest[];
  statuses: Record<string, SessionStatus>;
  selectedSessionID?: string;
  /** The environment this snapshot belongs to, when the bridge declares one. */
  environment?: EnvironmentInfo;
}

export const emptySnapshot = (): Snapshot => ({
  seq: 0,
  agent: null,
  models: [],
  sessions: [],
  messages: {},
  permissions: [],
  questions: [],
  statuses: {},
});
