import type { ClientState } from "./state.js";
import { stateForSession } from "./state.js";

/**
 * The agent inbox: everything across sessions that needs the user's
 * attention, derived purely from client state (no I/O, like the
 * reducer). Permission and question requests first, then failed
 * sends, then sessions still working.
 */
export type InboxItemKind = "permission" | "question" | "failed-send" | "working";

export interface InboxItem {
  kind: InboxItemKind;
  sessionID: string;
  sessionTitle: string;
  title: string;
  /** Epoch ms of the underlying request or message; 0 when unknown. */
  at: number;
  requestID?: string;
  messageID?: string;
  error?: string;
}

const KIND_ORDER: Record<InboxItemKind, number> = {
  permission: 0,
  question: 1,
  "failed-send": 2,
  working: 3,
};

/** Derives the attention list for the sidebar inbox panel. */
export function deriveInbox(state: ClientState): InboxItem[] {
  const items: InboxItem[] = [];
  for (const session of state.sessions) {
    const view = stateForSession(state, session.id);
    const sessionTitle = session.title || session.id;
    for (const request of view.permissions) {
      items.push({
        kind: "permission",
        sessionID: session.id,
        sessionTitle,
        title: request.title ?? `Allow ${request.kind}?`,
        at: request.createdAt,
        requestID: request.id,
      });
    }
    for (const request of view.questions) {
      items.push({
        kind: "question",
        sessionID: session.id,
        sessionTitle,
        title: request.questions[0]?.question ?? "Question",
        at: request.createdAt,
        requestID: request.id,
      });
    }
    for (const [messageID, status] of Object.entries(view.localSendStatus)) {
      if (status.kind !== "failed") continue;
      const message = view.messages.find((m) => m.id === messageID);
      items.push({
        kind: "failed-send",
        sessionID: session.id,
        sessionTitle,
        title: "Message failed to send",
        at: message?.createdAt ?? 0,
        messageID,
        error: status.error,
      });
    }
    if (view.status === "busy") {
      const at = view.messages.reduce((max, m) => Math.max(max, m.createdAt), 0);
      items.push({ kind: "working", sessionID: session.id, sessionTitle, title: "Agent working", at });
    }
  }
  items.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.at - a.at);
  return items;
}

/** Items that need a human decision or retry (everything but "working"). */
export function inboxAttentionCount(items: readonly InboxItem[]): number {
  return items.filter((item) => item.kind !== "working").length;
}
