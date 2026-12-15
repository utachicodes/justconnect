import type {
  Event,
  FilePart,
  Message,
  ModelInfo,
  PermissionRequest,
  QuestionRequest,
  Session,
  Snapshot,
} from "@justconnect/protocol";
import {
  emptyClientState,
  emptySessionState,
  stateForSession,
  type ClientState,
  type LocalSendStatus,
  type PendingSend,
  type SessionViewState,
} from "./state.js";

export const newId = (prefix = "local"): string =>
  `${prefix}-${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`}`;

function updateSession(
  state: ClientState,
  sessionID: string,
  update: (view: SessionViewState) => SessionViewState,
): ClientState {
  return {
    ...state,
    sessionStates: {
      ...state.sessionStates,
      [sessionID]: update(stateForSession(state, sessionID)),
    },
  };
}

function upsertSessionList(sessions: Session[], session: Session): Session[] {
  const rest = sessions.filter((s) => s.id !== session.id);
  return [session, ...rest];
}

/** Copy of `record` without `key` (drops a local-send tracking entry). */
function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  const copy = { ...record };
  delete copy[key];
  return copy;
}

/** Deduplicate by id. On collision the incoming (server) row wins. */
export function mergeMessages(
  existing: Message[],
  incoming: Message[],
  placement: "before" | "after" = "after",
): Message[] {
  const byID = new Map(existing.map((message) => [message.id, message]));
  for (const message of incoming) byID.set(message.id, message);
  const order = placement === "before"
    ? [...incoming.map((m) => m.id), ...existing.map((m) => m.id)]
    : [...existing.map((m) => m.id), ...incoming.map((m) => m.id)];
  const seen = new Set<string>();
  return order.filter((id) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  }).flatMap((id) => {
    const message = byID.get(id);
    return message ? [message] : [];
  });
}

function upsertMessageInto(view: SessionViewState, message: Message): SessionViewState {
  const index = view.messages.findIndex((m) => m.id === message.id);
  const localIndex = message.role === "user"
    ? view.messages.findIndex(
        (m) =>
          m.id.startsWith("local-") &&
          m.role === "user" &&
          view.localSendStatus[m.id]?.kind !== "failed",
      )
    : -1;

  const parts = message.parts.length > 0
    ? message.parts
    : (index >= 0 ? view.messages[index]?.parts ?? [] : []);

  const messages = [...view.messages];
  const target = index >= 0 ? index : localIndex;
  if (target >= 0) {
    const old = messages[target]!;
    messages[target] = { ...message, parts };
    const localSendStatus = withoutKey(view.localSendStatus, old.id);
    const pendingSends = withoutKey(view.pendingSends, old.id);
    return { ...view, messages, localSendStatus, pendingSends };
  }
  messages.push({ ...message, parts });
  return { ...view, messages };
}

function upsertPartInto(
  view: SessionViewState,
  messageID: string,
  part: Message["parts"][number],
): SessionViewState {
  const index = view.messages.findIndex((m) => m.id === messageID);
  if (index < 0) return view;
  const message = view.messages[index]!;
  const partIndex = message.parts.findIndex((p) => p.id === part.id);
  const parts = [...message.parts];
  if (partIndex >= 0) parts[partIndex] = part;
  else parts.push(part);
  const messages = [...view.messages];
  messages[index] = { ...message, parts };
  return { ...view, messages };
}

function applyDeltaInto(
  view: SessionViewState,
  messageID: string,
  partID: string,
  field: "text" | "reasoning",
  delta: string,
): SessionViewState {
  const index = view.messages.findIndex((m) => m.id === messageID);
  if (index < 0) return view;
  const message = view.messages[index]!;
  const partIndex = message.parts.findIndex((p) => p.id === partID);
  if (partIndex < 0) return view;
  const part = message.parts[partIndex]!;
  if (part.type !== field) return view;
  const parts = [...message.parts];
  parts[partIndex] = { ...part, text: part.text + delta };
  const messages = [...view.messages];
  messages[index] = { ...message, parts };
  return { ...view, messages };
}

/** Rebuild state from an authoritative snapshot from the relay. */
export function applySnapshot(_state: ClientState, snapshot: Snapshot): ClientState {
  const next: ClientState = {
    ...emptyClientState(),
    agent: snapshot.agent,
    ...(snapshot.environment ?? snapshot.agent?.environment
      ? { environment: snapshot.environment ?? snapshot.agent?.environment }
      : {}),
    models: snapshot.models,
    sessions: snapshot.sessions,
    // Prefer an active session for the default selection; an archived
    // session is only selected when every session is archived (or the
    // snapshot explicitly selected one).
    selectedSessionID:
      snapshot.selectedSessionID ??
      snapshot.sessions.find((s) => s.archivedAt === undefined)?.id ??
      snapshot.sessions[0]?.id ??
      null,
    lastSeq: snapshot.seq,
  };
  for (const session of snapshot.sessions) {
    next.sessionStates[session.id] = {
      ...emptySessionState(),
      messages: mergeMessages([], snapshot.messages[session.id] ?? []),
      status: snapshot.statuses[session.id] ?? session.status,
    };
  }
  for (const request of snapshot.permissions) {
    const view = stateForSession(next, request.sessionID);
    next.sessionStates[request.sessionID] = {
      ...view,
      permissions: view.permissions.some((p) => p.id === request.id)
        ? view.permissions
        : [...view.permissions, request],
    };
  }
  for (const request of snapshot.questions) {
    const view = stateForSession(next, request.sessionID);
    next.sessionStates[request.sessionID] = {
      ...view,
      questions: view.questions.some((q) => q.id === request.id)
        ? view.questions
        : [...view.questions, request],
    };
  }
  return next;
}

/**
 * Pure transition function. No I/O, no timers, no globals — the same reducer
 * runs in the bridge (building snapshots) and in every web client (rendering
 * them). All side effects live in the orchestrators that call it.
 */
export function applyEvent(state: ClientState, event: Event): ClientState {
  const next: ClientState = { ...state, lastSeq: Math.max(state.lastSeq, event.seq) };
  switch (event.type) {
    case "hello":
      return {
        ...next,
        agent: event.properties.agent,
        models: (event.properties.models as ModelInfo[]) ?? [],
        ...(event.properties.environment ?? event.properties.agent.environment
          ? {
              environment:
                event.properties.environment ?? event.properties.agent.environment,
            }
          : {}),
      };

    case "session.upsert": {
      const session = event.properties.session;
      const withStatus = updateSession(next, session.id, (view) => ({
        ...view,
        status: session.status,
      }));
      return { ...withStatus, sessions: upsertSessionList(withStatus.sessions, session) };
    }

    case "session.remove": {
      const { sessionID } = event.properties;
      const sessionStates = { ...next.sessionStates };
      delete sessionStates[sessionID];
      return {
        ...next,
        sessionStates,
        sessions: next.sessions.filter((s) => s.id !== sessionID),
        selectedSessionID: next.selectedSessionID === sessionID ? null : next.selectedSessionID,
      };
    }

    case "message.upsert": {
      const message = event.properties.message;
      return updateSession(next, message.sessionID, (view) => upsertMessageInto(view, message));
    }

    case "message.remove":
      return updateSession(next, event.properties.sessionID, (view) => {
        const { messageID } = event.properties;
        const localSendStatus = withoutKey(view.localSendStatus, messageID);
        const pendingSends = withoutKey(view.pendingSends, messageID);
        return {
          ...view,
          messages: view.messages.filter((m) => m.id !== messageID),
          localSendStatus,
          pendingSends,
        };
      });

    case "part.upsert":
      return updateSession(next, event.properties.sessionID, (view) =>
        upsertPartInto(view, event.properties.messageID, event.properties.part));

    case "part.remove":
      return updateSession(next, event.properties.sessionID, (view) => {
        const messages = view.messages.map((m) =>
          m.id === event.properties.messageID
            ? { ...m, parts: m.parts.filter((p) => p.id !== event.properties.partID) }
            : m,
        );
        return { ...view, messages };
      });

    case "part.delta":
      return updateSession(next, event.properties.sessionID, (view) => {
        const p = event.properties;
        return applyDeltaInto(view, p.messageID, p.partID, p.field, p.delta);
      });

    case "permission.ask":
      return updateSession(next, event.properties.request.sessionID, (view) => ({
        ...view,
        permissions: view.permissions.some((p) => p.id === event.properties.request.id)
          ? view.permissions
          : [...view.permissions, event.properties.request],
      }));

    case "permission.reply":
      return updateSession(next, event.properties.sessionID, (view) => ({
        ...view,
        permissions: view.permissions.filter((p) => p.id !== event.properties.requestID),
      }));

    case "question.ask":
      return updateSession(next, event.properties.request.sessionID, (view) => ({
        ...view,
        questions: view.questions.some((q) => q.id === event.properties.request.id)
          ? view.questions
          : [...view.questions, event.properties.request],
      }));

    case "question.reply":
    case "question.reject":
      return updateSession(next, event.properties.sessionID, (view) => ({
        ...view,
        questions: view.questions.filter((q) => q.id !== event.properties.requestID),
      }));

    case "status.change": {
      const { sessionID, status, message } = event.properties;
      return updateSession(next, sessionID, (view) => ({
        ...view,
        status,
        statusMessage: message,
        error: status === "busy" || status === "idle" ? undefined : view.error,
      }));
    }

    case "error": {
      const { sessionID, message, fatal } = event.properties;
      const withGlobal = fatal ? { ...next, globalError: message } : next;
      if (!sessionID) return withGlobal;
      return updateSession(withGlobal, sessionID, (view) => ({
        ...view,
        error: message,
        status: "error",
      }));
    }

    case "log":
      return next;
  }
}

// --- Optimistic send helpers (used by the web client and bridge alike) ---

export function addOptimisticMessage(
  state: ClientState,
  sessionID: string,
  input: { text: string; attachments?: FilePart[]; model?: string; provider?: string; directory?: string; language?: string },
  status: LocalSendStatus = { kind: "queued" },
): { state: ClientState; message: Message } {
  const id = newId();
  const parts: Message["parts"] = [
    ...(input.attachments ?? []),
    ...(input.text ? [{ id: newId("part"), type: "text" as const, text: input.text }] : []),
  ];
  const message: Message = {
    id,
    sessionID,
    role: "user",
    parts,
    createdAt: Date.now(),
    ...(input.model ? { model: input.model } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
    local: true,
  };
  const pending: PendingSend = {
    text: input.text,
    attachments: input.attachments ?? [],
    sessionID,
    ...(input.model ? { model: input.model } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.directory ? { directory: input.directory } : {}),
    ...(input.language ? { language: input.language } : {}),
  };
  return {
    message,
    state: updateSession(state, sessionID, (view) => ({
      ...view,
      messages: [...view.messages, message],
      localSendStatus: { ...view.localSendStatus, [id]: status },
      pendingSends: { ...view.pendingSends, [id]: pending },
      status: "busy",
    })),
  };
}

export function setLocalSendStatus(
  state: ClientState,
  sessionID: string,
  messageID: string,
  status: LocalSendStatus,
): ClientState {
  return updateSession(state, sessionID, (view) => ({
    ...view,
    localSendStatus: { ...view.localSendStatus, [messageID]: status },
  }));
}

export function acceptSend(
  state: ClientState,
  localID: string,
  serverMessage: Message,
): ClientState {
  return updateSession(state, serverMessage.sessionID, (view) => {
    const index = view.messages.findIndex((m) => m.id === localID);
    const localParts = index >= 0 ? view.messages[index]!.parts : [];
    const message: Message = {
      ...serverMessage,
      parts: serverMessage.parts.length > 0 ? serverMessage.parts : localParts,
    };
    const messages = [...view.messages];
    const serverIndex = messages.findIndex((m) => m.id === serverMessage.id);
    if (index >= 0) {
      // An adapter may emit the event before the command result arrives. In
      // that case the server copy is already in the transcript, so remove it
      // instead of leaving two rows with the same id.
      if (serverIndex >= 0 && serverIndex !== index) {
        messages.splice(serverIndex, 1);
        messages[index > serverIndex ? index - 1 : index] = message;
      } else {
        messages[index] = message;
      }
    } else if (serverIndex >= 0) {
      messages[serverIndex] = message;
    } else {
      messages.push(message);
    }
    const localSendStatus = withoutKey(view.localSendStatus, localID);
    const pendingSends = withoutKey(view.pendingSends, localID);
    return { ...view, messages, localSendStatus, pendingSends };
  });
}

export function discardLocalMessage(state: ClientState, sessionID: string, messageID: string): ClientState {
  return updateSession(state, sessionID, (view) => {
    const localSendStatus = withoutKey(view.localSendStatus, messageID);
    const pendingSends = withoutKey(view.pendingSends, messageID);
    return {
      ...view,
      messages: view.messages.filter((m) => m.id !== messageID),
      localSendStatus,
      pendingSends,
    };
  });
}

export function findPermission(
  state: ClientState,
  requestID: string,
): { sessionID: string; request: PermissionRequest } | undefined {
  for (const [sessionID, view] of Object.entries(state.sessionStates)) {
    const request = view.permissions.find((p) => p.id === requestID);
    if (request) return { sessionID, request };
  }
  return undefined;
}

export function findQuestion(
  state: ClientState,
  requestID: string,
): { sessionID: string; request: QuestionRequest } | undefined {
  for (const [sessionID, view] of Object.entries(state.sessionStates)) {
    const request = view.questions.find((q) => q.id === requestID);
    if (request) return { sessionID, request };
  }
  return undefined;
}

export function selectSession(state: ClientState, sessionID: string | null): ClientState {
  return { ...state, selectedSessionID: sessionID };
}
