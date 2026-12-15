import type {
  AgentInfo,
  EnvironmentInfo,
  FilePart,
  Message,
  ModelInfo,
  PermissionRequest,
  QuestionRequest,
  Session,
  SessionStatus,
  Snapshot,
} from "@justconnect/protocol";

export type LocalSendStatus =
  | { kind: "queued" | "sending" | "accepted" }
  | { kind: "failed"; error: string };

/** Payload kept alongside an optimistic message so it can be replayed. */
export interface PendingSend {
  text: string;
  attachments: FilePart[];
  sessionID?: string;
  model?: string;
  provider?: string;
  directory?: string;
  /** BCP-47 reply-language hint (see protocol `message.send`). */
  language?: string;
}

/** A mutable projection of one session, mirroring the agent's own state. */
export interface SessionViewState {
  messages: Message[];
  olderCursor?: string;
  hasMore: boolean;
  status: SessionStatus;
  statusMessage?: string;
  permissions: PermissionRequest[];
  questions: QuestionRequest[];
  error?: string;
  localSendStatus: Record<string, LocalSendStatus>;
  pendingSends: Record<string, PendingSend>;
}

export const emptySessionState = (): SessionViewState => ({
  messages: [],
  hasMore: false,
  status: "idle",
  permissions: [],
  questions: [],
  localSendStatus: {},
  pendingSends: {},
});

export interface ClientState {
  agent: AgentInfo | null;
  /** The environment this state belongs to, when declared. */
  environment?: EnvironmentInfo;
  models: ModelInfo[];
  sessions: Session[];
  selectedSessionID: string | null;
  sessionStates: Record<string, SessionViewState>;
  /** Highest event seq applied — used to resume without duplicate events. */
  lastSeq: number;
  globalError?: string;
}

export const emptyClientState = (): ClientState => ({
  agent: null,
  models: [],
  sessions: [],
  selectedSessionID: null,
  sessionStates: {},
  lastSeq: 0,
});

/** A session is archived exactly when it carries an `archivedAt` timestamp. */
export function isArchivedSession(session: Session): boolean {
  return typeof session.archivedAt === "number";
}

/** Split a session list into active and archived sessions, preserving order. */
export function partitionSessions(sessions: Session[]): { active: Session[]; archived: Session[] } {
  const active: Session[] = [];
  const archived: Session[] = [];
  for (const session of sessions) {
    (isArchivedSession(session) ? archived : active).push(session);
  }
  return { active, archived };
}

export function stateForSession(state: ClientState, sessionID: string): SessionViewState {
  return state.sessionStates[sessionID] ?? emptySessionState();
}

/** Build the replayable snapshot a relay hands to a newly paired viewer. */
export function toSnapshot(state: ClientState): Snapshot {
  const messages: Record<string, Message[]> = {};
  const statuses: Record<string, SessionStatus> = {};
  for (const [id, sessionState] of Object.entries(state.sessionStates)) {
    messages[id] = sessionState.messages;
    statuses[id] = sessionState.status;
  }
  return {
    seq: state.lastSeq,
    agent: state.agent,
    models: state.models,
    sessions: state.sessions,
    messages,
    permissions: Object.values(state.sessionStates).flatMap((s) => s.permissions),
    questions: Object.values(state.sessionStates).flatMap((s) => s.questions),
    statuses,
    ...(state.selectedSessionID ? { selectedSessionID: state.selectedSessionID } : {}),
    ...(state.environment ? { environment: state.environment } : {}),
  };
}
