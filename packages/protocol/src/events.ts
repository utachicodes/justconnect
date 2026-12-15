import type {
  AgentInfo,
  EnvironmentInfo,
  Message,
  Part,
  PermissionRequest,
  QuestionRequest,
  Session,
  SessionStatus,
} from "./types.js";

interface EventMeta {
  /** Monotonic sequence assigned by the bridge; clients dedupe on it. */
  seq: number;
  at: number;
}

/** Bridge → relay → clients. Forward-compatible: unknown types are ignored. */
export type Event =
  | (EventMeta & {
      type: "hello";
      properties: { agent: AgentInfo; models: unknown[]; environment?: EnvironmentInfo };
    })
  | (EventMeta & { type: "session.upsert"; properties: { session: Session } })
  | (EventMeta & { type: "session.remove"; properties: { sessionID: string } })
  | (EventMeta & { type: "message.upsert"; properties: { message: Message } })
  | (EventMeta & { type: "message.remove"; properties: { sessionID: string; messageID: string } })
  | (EventMeta & { type: "part.upsert"; properties: { sessionID: string; messageID: string; part: Part } })
  | (EventMeta & {
      type: "part.remove";
      properties: { sessionID: string; messageID: string; partID: string };
    })
  | (EventMeta & {
      type: "part.delta";
      properties: {
        sessionID: string;
        messageID: string;
        partID: string;
        field: "text" | "reasoning";
        delta: string;
      };
    })
  | (EventMeta & { type: "permission.ask"; properties: { request: PermissionRequest } })
  | (EventMeta & {
      type: "permission.reply";
      properties: { sessionID: string; requestID: string; reply: string };
    })
  | (EventMeta & { type: "question.ask"; properties: { request: QuestionRequest } })
  | (EventMeta & {
      type: "question.reply";
      properties: { sessionID: string; requestID: string; answers: string[][] };
    })
  | (EventMeta & {
      type: "question.reject";
      properties: { sessionID: string; requestID: string };
    })
  | (EventMeta & {
      type: "status.change";
      properties: {
        sessionID: string;
        status: SessionStatus;
        message?: string;
        attempt?: number;
        next?: number;
      };
    })
  | (EventMeta & {
      type: "error";
      properties: { sessionID?: string; message: string; code?: string; fatal?: boolean };
    })
  | (EventMeta & {
      type: "log";
      properties: { level: "debug" | "info" | "warn" | "error"; message: string; detail?: string };
    });

export type EventType = Event["type"];

/** Session-scoped events are routed into per-session state by the reducer. */
export function eventSessionID(event: Event, selected?: string): string | undefined {
  switch (event.type) {
    case "session.upsert":
      return event.properties.session.id;
    case "session.remove":
      return event.properties.sessionID;
    case "message.upsert":
      return event.properties.message.sessionID;
    case "message.remove":
    case "part.upsert":
    case "part.remove":
    case "part.delta":
    case "status.change":
      return event.properties.sessionID;
    case "permission.ask":
      return event.properties.request.sessionID;
    case "permission.reply":
    case "question.ask":
    case "question.reply":
    case "question.reject":
      return event.type === "question.ask"
        ? event.properties.request.sessionID
        : event.properties.sessionID;
    case "error":
      return event.properties.sessionID ?? selected;
    default:
      return undefined;
  }
}
