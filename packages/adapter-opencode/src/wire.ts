import type {
  Message,
  ModelInfo,
  Part,
  PartStatus,
  PermissionRequest,
  QuestionRequest,
  Session,
  SessionStatus,
} from "@justconnect/core";

/** OpenCode wire shapes are vendor-owned; keep this boundary intentionally loose. */
type Wire = Record<string, unknown>;

const text = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" ? value : fallback;
const obj = (value: unknown): Wire => (typeof value === "object" && value !== null ? (value as Wire) : {});
const arr = (value: unknown): Wire[] => (Array.isArray(value) ? (value as Wire[]) : []);

export function toSession(info: Wire): Session {
  const time = obj(info.time);
  return {
    id: text(info.id),
    title: text(info.title) || "Untitled",
    ...(text(info.directory) ? { directory: text(info.directory) } : {}),
    status: "idle",
    createdAt: num(time.created, Date.now()),
    updatedAt: num(time.updated, num(time.created, Date.now())),
    ...(text(info.parentID) ? { parentID: text(info.parentID) } : {}),
    ...(typeof time.archived === "number" ? { archivedAt: time.archived } : {}),
  };
}

function toStatus(wire: Wire): { status: SessionStatus; message?: string; attempt?: number; next?: number } {
  const kind = text(wire.type, "idle");
  if (kind === "busy") return { status: "busy" };
  if (kind === "retry") {
    return {
      status: "retry",
      message: text(wire.message, "Retrying…"),
      attempt: num(wire.attempt, 1),
      next: num(wire.next),
    };
  }
  return { status: "idle" };
}
export { toStatus };

function toolStatus(value: unknown): PartStatus {
  const status = text(value, "pending");
  if (status === "completed" || status === "error" || status === "running") return status;
  return "pending";
}

export function toPart(part: Wire): Part {
  const id = text(part.id);
  switch (text(part.type)) {
    case "file":
      return {
        id,
        type: "file",
        mime: text(part.mime, "application/octet-stream"),
        ...(text(part.filename) ? { filename: text(part.filename) } : {}),
        url: text(part.url),
      };
    case "tool": {
      const state = obj(part.state);
      return {
        id,
        type: "tool",
        tool: text(part.tool, "tool"),
        ...(text(part.callID) ? { callID: text(part.callID) } : {}),
        status: toolStatus(state.status ?? part.status),
        ...(text(state.title) ? { title: text(state.title) } : {}),
        ...(state.input ?? part.input ? { input: state.input ?? part.input } : {}),
        ...(text(state.output) ? { output: text(state.output) } : {}),
        ...(text(state.error) ? { error: text(state.error) } : {}),
      };
    }
    case "reasoning":
      return { id, type: "reasoning", text: text(part.text) };
    case "error":
      return { id, type: "error", message: text(obj(part.state).error ?? part.error, "Unknown error") };
    default:
      return { id, type: "text", text: text(part.text) };
  }
}

export function toMessage(envelope: Wire): Message {
  const info = obj(envelope.info);
  const model = obj(info.model);
  const time = obj(info.time);
  return {
    id: text(info.id),
    sessionID: text(info.sessionID),
    role: (["user", "assistant", "system"].includes(text(info.role)) ? text(info.role) : "assistant") as Message["role"],
    parts: arr(envelope.parts).map(toPart),
    createdAt: num(time.created, Date.now()),
    ...(text(model.modelID ?? info.modelID) ? { model: text(model.modelID ?? info.modelID) } : {}),
    ...(text(model.providerID ?? info.providerID) ? { provider: text(model.providerID ?? info.providerID) } : {}),
    ...(text(info.agent) ? { agent: text(info.agent) } : {}),
  };
}

export function toPermission(request: Wire): PermissionRequest {
  const tool = obj(request.tool);
  return {
    id: text(request.id),
    sessionID: text(request.sessionID),
    kind: text(request.permission, "other"),
    title: `Allow ${text(request.permission, "action")}?`,
    patterns: arr(request.patterns).map((p) => text(p)),
    metadata: obj(request.metadata),
    ...(text(tool.messageID) ? { messageID: text(tool.messageID) } : {}),
    ...(text(tool.callID) ? { callID: text(tool.callID) } : {}),
    createdAt: Date.now(),
  };
}

export function toQuestion(request: Wire): QuestionRequest {
  return {
    id: text(request.id),
    sessionID: text(request.sessionID),
    questions: arr(request.questions).map((q) => ({
      question: text(q.question),
      header: text(q.header, "Question"),
      options: arr(q.options).map((o) => ({
        label: text(o.label),
        description: text(o.description) || undefined,
      })),
      ...(typeof q.multiple === "boolean" ? { multiple: q.multiple } : {}),
      ...(typeof q.custom === "boolean" ? { custom: q.custom } : {}),
    })),
    ...(obj(request.tool).messageID ? { tool: "question" } : {}),
    createdAt: Date.now(),
  };
}

export function toModels(providers: Wire): ModelInfo[] {
  const connected: string[] = Array.isArray(providers.connected)
    ? providers.connected.map((id: unknown) => text(id))
    : [];
  return arr(providers.all).flatMap((provider) => {
    const providerID = text(provider.id);
    if (connected.length > 0 && !connected.includes(providerID)) return [];
    return Object.entries(obj(provider.models)).map(([id, model]) => ({
      id: text((model as Wire).id, id),
      name: text((model as Wire).name, id),
      provider: providerID,
    }));
  });
}

/** Accept both the flat and nested SSE payload shapes the server emits. */
export function unwrapEvent(payload: Wire): Wire {
  if (payload.payload && typeof payload.payload === "object") {
    return obj(payload.payload);
  }
  return payload;
}
