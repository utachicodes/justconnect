import type {
  Message,
  ModelInfo,
  Part,
  PartStatus,
  PermissionRequest,
  Session,
  SessionStatus,
} from "@justconnect/core";

/**
 * Mapping for the OpenCode v2 HTTP API (`/api/*`). Shapes are vendor-owned;
 * keep this boundary intentionally loose, like `wire.ts` does for v1.
 */
type Wire = Record<string, unknown>;

const text = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" ? value : fallback;
const obj = (value: unknown): Wire => (typeof value === "object" && value !== null ? (value as Wire) : {});
const arr = (value: unknown): Wire[] => (Array.isArray(value) ? (value as Wire[]) : []);

export function toSession(info: Wire): Session {
  const time = obj(info.time);
  const location = obj(info.location);
  const created = num(time.created, Date.now());
  return {
    id: text(info.id),
    title: text(info.title) || "Untitled",
    ...(text(location.directory) ? { directory: text(location.directory) } : {}),
    status: "idle",
    createdAt: created,
    updatedAt: num(time.updated, created),
    ...(text(info.parentID) ? { parentID: text(info.parentID) } : {}),
    ...(text(obj(info.model).id) ? { model: text(obj(info.model).id) } : {}),
    ...(text(obj(info.model).providerID) ? { provider: text(obj(info.model).providerID) } : {}),
    ...(typeof time.archived === "number" ? { archivedAt: time.archived } : {}),
  };
}

export function toStatus(wire: Wire): { status: SessionStatus; message?: string; attempt?: number; next?: number } {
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

function toolStatus(value: unknown): PartStatus {
  const status = text(value, "pending");
  if (status === "completed" || status === "error" || status === "running") return status;
  // `streaming` means the call arguments are still arriving.
  return "pending";
}

function toolOutput(state: Wire): string | undefined {
  const parts = arr(state.content).filter((part) => text(part.type) === "text");
  if (parts.length === 0) return undefined;
  return parts.map((part) => text(part.text)).join("\n");
}

/**
 * Part ids: text and reasoning blocks have no id on the wire, so they are
 * addressed by their per-kind ordinal. Tool blocks carry their own call id.
 */
export const partID = (messageID: string, kind: string, ordinal: number): string =>
  `${messageID}:${kind}:${ordinal}`;

export function toPart(block: Wire, messageID: string, ordinal: number): Part {
  switch (text(block.type)) {
    case "reasoning":
      return { id: partID(messageID, "reasoning", ordinal), type: "reasoning", text: text(block.text) };
    case "tool": {
      const state = obj(block.state);
      const input = state.input;
      const output = toolOutput(state);
      const error = text(obj(state.error).message);
      return {
        id: text(block.id, partID(messageID, "tool", ordinal)),
        type: "tool",
        tool: text(block.name, "tool"),
        ...(text(block.id) ? { callID: text(block.id) } : {}),
        status: toolStatus(state.status),
        ...(input !== undefined ? { input } : {}),
        ...(output ? { output } : {}),
        ...(error ? { error } : {}),
      };
    }
    default:
      return { id: partID(messageID, "text", ordinal), type: "text", text: text(block.text) };
  }
}

function userParts(raw: Wire): Part[] {
  const id = text(raw.id);
  const parts: Part[] = [];
  if (text(raw.text)) parts.push({ id: partID(id, "text", 0), type: "text", text: text(raw.text) });
  arr(raw.files).forEach((file, index) => {
    const source = obj(file.source);
    const url = text(source.uri) || `data:${text(file.mime, "application/octet-stream")};base64,${text(file.data)}`;
    parts.push({
      id: partID(id, "file", index),
      type: "file",
      mime: text(file.mime, "application/octet-stream"),
      ...(text(file.name) ? { filename: text(file.name) } : {}),
      url,
    });
  });
  return parts;
}

export function toMessage(raw: Wire, sessionIDHint = ""): Message | null {
  const id = text(raw.id);
  // History rows omit sessionID; the route already scopes them to one session.
  const sessionID = text(raw.sessionID) || sessionIDHint;
  if (!id || !sessionID) return null;
  const time = obj(raw.time);
  const createdAt = num(time.created, Date.now());
  switch (text(raw.type)) {
    case "user":
      return { id, sessionID, role: "user", parts: userParts(raw), createdAt };
    case "system":
      return { id, sessionID, role: "system", parts: [{ id: partID(id, "text", 0), type: "text", text: text(raw.text) }], createdAt };
    case "assistant": {
      const model = obj(raw.model);
      const ordinals = { text: 0, reasoning: 0, tool: 0 };
      return {
        id,
        sessionID,
        role: "assistant",
        parts: arr(raw.content).map((block) => {
          const kind = text(block.type);
          const key = kind === "reasoning" ? "reasoning" : kind === "tool" ? "tool" : "text";
          return toPart(block, id, ordinals[key]++);
        }),
        createdAt,
        ...(text(model.id) ? { model: text(model.id) } : {}),
        ...(text(model.providerID) ? { provider: text(model.providerID) } : {}),
        ...(text(raw.agent) ? { agent: text(raw.agent) } : {}),
      };
    }
    default:
      return null;
  }
}

export function toPermission(request: Wire): PermissionRequest {
  const source = obj(request.source);
  const action = text(request.action, "action");
  return {
    id: text(request.id),
    sessionID: text(request.sessionID),
    kind: action,
    title: text(request.message) || `Allow ${action}?`,
    patterns: arr(request.resources).map((resource) => text(resource)),
    metadata: obj(request.metadata),
    ...(text(source.type) === "tool" && text(source.messageID) ? { messageID: text(source.messageID) } : {}),
    ...(text(source.type) === "tool" && text(source.id) ? { callID: text(source.id) } : {}),
    createdAt: Date.now(),
  };
}

/** v2 models are a flat, already-resolved list. */
export function toModels(models: Wire[]): ModelInfo[] {
  return models
    .filter((model) => obj(model).enabled !== false)
    .map((model) => {
      const id = text(model.modelID) || text(model.id);
      return { id, name: text(model.name, id), provider: text(model.providerID) };
    })
    .filter((model) => model.id.length > 0);
}
