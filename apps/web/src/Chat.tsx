import { useEffect, useMemo, useState } from "react";
import { partitionSessions, type Session } from "@justconnect/core";
import { Composer } from "./Composer.js";
import { Icon } from "./icons.js";
import { InboxPanel } from "./InboxPanel.js";
import { MessageList } from "./MessageList.js";
import { Sheet } from "./Sheet.js";
import type { JustConnect } from "./useJustConnect.js";

type Sheet = "model" | "settings" | "debug" | null;

const isTypingTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
};

const statusLabel = (jc: JustConnect): string => {
  if (jc.bridgeOffline) return "Agent offline";
  if (jc.status !== "connected") return jc.status;
  return jc.state.selectedSessionID
    ? jc.state.sessionStates[jc.state.selectedSessionID]?.status ?? "idle"
    : "ready";
};

export function Chat({ jc }: { jc: JustConnect }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [search, setSearch] = useState("");
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [model, setModel] = useState<{ id: string; provider: string } | null>(null);

  const sessions = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return jc.state.sessions;
    return jc.state.sessions.filter(
      (session) =>
        session.title.toLowerCase().includes(query) ||
        (session.directory ?? "").toLowerCase().includes(query),
    );
  }, [jc.state.sessions, search]);

  const { active, archived } = useMemo(() => partitionSessions(sessions), [sessions]);
  // Searching expands Archived so matches there are never hidden behind the fold.
  const showArchived = archivedOpen || search.trim().length > 0;

  const selected = jc.state.sessions.find((session) => session.id === jc.state.selectedSessionID);
  const modelName = model?.id ?? "Model";

  const select = (session: Session) => {
    setSidebarOpen(false);
    jc.selectSession(session.id);
  };

  const createNewSession = () => {
    void jc.createSession().catch(() => undefined);
  };

  const restore = (session: Session) => {
    // Surface adapter errors (e.g. an agent that cannot unarchive) instead
    // of swallowing them, so a failed restore never looks like a dead button.
    void jc.sendCommand("session.restore", { sessionID: session.id }).catch((cause) => {
      jc.setError(cause instanceof Error ? cause.message : String(cause));
    });
  };

  const { createSession } = jc;
  useEffect(() => {
    if (!sidebarOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setSidebarOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sidebarOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "n") return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.repeat || event.defaultPrevented) return;
      if (isTypingTarget(event.target)) return;
      event.preventDefault();
      void createSession().catch(() => undefined);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [createSession]);

  return (
    <div className="chat-shell">
      <aside className={`sidebar ${sidebarOpen ? "open" : ""}`}>
        <div className="sidebar-header">
          <div className="brand small-brand">
            <div className="brand-mark"><Icon name="link" size={18} /></div>
            <span>justconnect</span>
          </div>
          <button className="icon-button" aria-label="Close sidebar" onClick={() => setSidebarOpen(false)}>
            <Icon name="x" size={18} />
          </button>
        </div>
        <div className="sidebar-search">
          <Icon name="search" size={16} />
          <input placeholder="Search sessions" value={search} onChange={(event) => setSearch(event.target.value)} />
        </div>
        <InboxPanel
          jc={jc}
          onSelectSession={(sessionID) => {
            const session = jc.state.sessions.find((s) => s.id === sessionID);
            if (session) select(session);
            else jc.selectSession(sessionID);
          }}
        />
        <div className="session-list">
          {sessions.length === 0 && (
            <p className="muted sidebar-empty">
              {search.trim() ? "No sessions match your search." : "No sessions yet."}
            </p>
          )}
          {active.length === 0 && archived.length > 0 && (
            <p className="muted sidebar-empty">No active sessions.</p>
          )}
          {active.map((session) => (
            <div
              key={session.id}
              className={`session-row ${session.id === jc.state.selectedSessionID ? "selected" : ""}`}
            >
              <button
                type="button"
                className="session-main"
                aria-current={session.id === jc.state.selectedSessionID ? "true" : undefined}
                onClick={() => select(session)}
              >
                <span className={`status-dot ${session.status}`} />
                <span className="session-copy">
                  <strong>{session.title}</strong>
                  {session.directory && <small>{session.directory}</small>}
                </span>
              </button>
              <button
                className="icon-button small"
                aria-label={`Archive ${session.title}`}
                onClick={(event) => {
                  event.stopPropagation();
                  void jc.sendCommand("session.archive", { sessionID: session.id }).catch(() => undefined);
                }}
              >
                <Icon name="trash" size={14} />
              </button>
            </div>
          ))}
          {archived.length > 0 && (
            <>
              <button
                className="archived-toggle"
                aria-expanded={showArchived}
                onClick={() => setArchivedOpen((open) => !open)}
              >
                <span className={`archived-chevron ${showArchived ? "open" : ""}`}>
                  <Icon name="chevron" size={14} />
                </span>
                <span>Archived ({archived.length})</span>
              </button>
              {showArchived &&
                archived.map((session) => (
                  <div key={session.id} className="session-row archived-row">
                    <span className={`status-dot ${session.status}`} />
                    <span className="session-copy">
                      <strong>{session.title}</strong>
                      {session.directory && <small>{session.directory}</small>}
                    </span>
                    <button
                      className="restore-button"
                      aria-label={`Restore ${session.title}`}
                      onClick={() => restore(session)}
                    >
                      <Icon name="refresh" size={14} /> Restore
                    </button>
                  </div>
                ))}
            </>
          )}
        </div>
        <div className="sidebar-footer">
          <div className="agent-line">
            <Icon name="terminal" size={15} />
            <span>{jc.state.agent?.name ?? "Connected agent"}</span>
            {jc.currentEnvironment && (
              <span className="env-chip" title="Current environment">
                {jc.currentEnvironment.name}
              </span>
            )}
          </div>
          <button
            className="small-button wide"
            onClick={() => {
              jc.disconnect();
              setSidebarOpen(false);
            }}
          >
            Disconnect
          </button>
        </div>
      </aside>

      {sidebarOpen && <div className="scrim" onClick={() => setSidebarOpen(false)} />}

      <main className="chat-main">
        <header className="chat-header">
          <button className="icon-button" aria-label="Open sessions" onClick={() => setSidebarOpen(true)}>
            <Icon name="menu" size={20} />
          </button>
          <div className="chat-title">
            <strong>{selected?.title ?? (jc.state.selectedSessionID ? "Session" : "New chat")}</strong>
            {selected?.directory && <small>{selected.directory}</small>}
          </div>
          <button className="status-button" onClick={() => setSheet("debug")} title="Open debug log">
            <span className={`status-dot ${statusLabel(jc)}`} /> {statusLabel(jc)}
          </button>
          <button
            className="small-button"
            title="New session (press n)"
            aria-keyshortcuts="n"
            onClick={createNewSession}
          >
            <Icon name="plus" size={14} /> New
          </button>
          <button className="icon-button" aria-label="Settings" onClick={() => setSheet("settings")}>
            <Icon name="settings" size={18} />
          </button>
        </header>

        {jc.bridgeOffline && <div className="banner warn"><Icon name="info" size={15} /> The agent bridge is offline. Messages will be queued.</div>}
        {jc.error && (
          <div className="banner error">
            <Icon name="info" size={15} /> {jc.error}
            <button className="icon-button small" aria-label="Dismiss" onClick={() => jc.setError(null)}><Icon name="x" size={13} /></button>
          </div>
        )}

        <MessageList jc={jc} />
        <Composer jc={jc} model={model?.id} provider={model?.provider} modelName={modelName} onPickModel={() => setSheet("model")} />
      </main>

      {sheet && (
        <Sheet
          title={sheet === "model" ? "Choose model" : sheet === "settings" ? "Settings" : "Debug log"}
          onClose={() => setSheet(null)}
        >
            {sheet === "model" && (
              <div className="sheet-body model-list">
                {jc.state.models.length === 0 && <p className="muted">This agent does not expose a model list.</p>}
                {jc.state.models.map((item) => (
                  <button
                    key={`${item.provider}/${item.id}`}
                    className={`model-row ${model?.id === item.id && model?.provider === item.provider ? "active" : ""}`}
                    onClick={() => {
                      setModel({ id: item.id, provider: item.provider });
                      setSheet(null);
                    }}
                  >
                    <span><strong>{item.name}</strong><small>{item.provider}</small></span>
                    {model?.id === item.id && <Icon name="check" size={16} />}
                  </button>
                ))}
              </div>
            )}
            {sheet === "settings" && (
              <div className="sheet-body settings-body">
                <div className="setting-row"><span>Relay</span><code>{jc.relayURL}</code></div>
                <div className="setting-row"><span>Agent</span><code>{jc.state.agent?.platform ?? "unknown"}</code></div>
                <div className="setting-row"><span>Status</span><code>{jc.status}</code></div>
                <button className="small-button wide" onClick={() => setSheet("debug")}><Icon name="log" size={14} /> View debug log</button>
                <button className="small-button wide danger" onClick={() => { jc.disconnect(); setSheet(null); }}>Disconnect & pair again</button>
              </div>
            )}
            {sheet === "debug" && (
              <div className="sheet-body debug-list">
                {jc.logs.length === 0 && <p className="muted">No events yet.</p>}
                {[...jc.logs].reverse().map((entry) => (
                  <div key={entry.id} className="debug-row">
                    <time>{new Date(entry.at).toLocaleTimeString()}</time>
                    <span className={`debug-level ${entry.level}`}>{entry.level}</span>
                    <span>{entry.message}</span>
                  </div>
                ))}
              </div>
            )}
        </Sheet>
      )}
    </div>
  );
}
