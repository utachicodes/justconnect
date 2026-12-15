import { useMemo } from "react";
import { deriveInbox, inboxAttentionCount, type InboxItemKind } from "@justconnect/core";
import { Icon, type IconName } from "./icons.js";
import type { JustConnect } from "./useJustConnect.js";

const KIND_ICON: Record<InboxItemKind, IconName> = {
  permission: "bolt",
  question: "info",
  "failed-send": "x",
  working: "bot",
};

const KIND_LABEL: Record<InboxItemKind, string> = {
  permission: "Permission needed",
  question: "Question",
  "failed-send": "Send failed",
  working: "Working",
};

/**
 * The agent inbox: everything across sessions that needs the user,
 * derived from client state by core's `deriveInbox`. Tapping an item
 * opens its session, where the permission/question card (or the failed
 * message with retry) already lives.
 */
export function InboxPanel({ jc, onSelectSession }: { jc: JustConnect; onSelectSession: (sessionID: string) => void }) {
  const items = useMemo(() => deriveInbox(jc.state), [jc.state]);
  const attention = inboxAttentionCount(items);
  return (
    <section className="inbox" aria-label="Agent inbox">
      <div className="inbox-head">
        <Icon name="inbox" size={14} />
        <span>Inbox</span>
        {attention > 0 && <span className="inbox-badge">{attention}</span>}
      </div>
      {items.length === 0 ? (
        <p className="muted inbox-empty">Inbox clear</p>
      ) : (
        <ul className="inbox-list">
          {items.map((item, index) => (
            <li key={`${item.kind}-${item.sessionID}-${item.requestID ?? item.messageID ?? index}`}>
              <button type="button" className="inbox-item" onClick={() => onSelectSession(item.sessionID)}>
                <Icon name={KIND_ICON[item.kind]} size={14} />
                <span className="inbox-copy">
                  <strong>{item.title}</strong>
                  <small>
                    {KIND_LABEL[item.kind]} · {item.sessionTitle}
                    {item.error ? ` — ${item.error}` : ""}
                  </small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
