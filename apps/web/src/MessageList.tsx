import { useEffect, useRef, useState } from "react";
import type {
  FilePart,
  Message,
  Part,
  PermissionRequest,
  QuestionRequest,
  ToolPart,
} from "@justconnect/core";
import { Icon } from "./icons.js";
import type { JustConnect } from "./useJustConnect.js";

const time = (value: number): string =>
  new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function PartView({ part }: { part: Part }) {
  switch (part.type) {
    case "text":
      return <div className="text-part">{part.text}</div>;
    case "reasoning":
      return (
        <details className="reasoning-part">
          <summary><Icon name="brain" size={14} /> Thoughts</summary>
          <div className="reasoning-body">{part.text}</div>
        </details>
      );
    case "tool":
      return <ToolView part={part} />;
    case "file":
      return <FileView part={part} />;
    case "error":
      return <div className="error-part">{part.message}</div>;
  }
}

function ToolView({ part }: { part: ToolPart }) {
  const label = part.title || part.tool;
  return (
    <details className="tool-part" open={part.status === "running"}>
      <summary>
        <Icon name="tool" size={14} />
        <span className="tool-name">{label}</span>
        <span className={`tool-status status-${part.status}`}>{part.status}</span>
      </summary>
      {part.input !== undefined && <pre className="tool-io">{JSON.stringify(part.input, null, 2).slice(0, 2000)}</pre>}
      {part.output && <pre className="tool-io">{part.output.slice(0, 4000)}</pre>}
      {part.error && <pre className="tool-io tool-error">{part.error}</pre>}
    </details>
  );
}

function FileView({ part }: { part: FilePart }) {
  if (part.mime.startsWith("image/") && part.url.startsWith("data:")) {
    return <img className="attachment-image" src={part.url} alt={part.filename ?? "attachment"} />;
  }
  return (
    <a className="file-part" href={part.url} target="_blank" rel="noreferrer">
      <Icon name="paperclip" size={14} /> {part.filename ?? part.mime}
    </a>
  );
}

function MessageView({
  message,
  jc,
}: {
  message: Message;
  jc: JustConnect;
}) {
  const status = jc.state.sessionStates[message.sessionID]?.localSendStatus[message.id];
  return (
    <article className={`message message-${message.role}`}>
      <div className="message-meta">
        <span className="avatar"><Icon name={message.role === "user" ? "user" : "bot"} size={14} /></span>
        <strong>{message.role === "user" ? "You" : "Agent"}</strong>
        <time>{time(message.createdAt)}</time>
        {message.model && <span className="model-tag">{message.model}</span>}
      </div>
      <div className="message-parts">
        {message.parts.map((part) => <PartView key={part.id} part={part} />)}
        {message.parts.length === 0 && <span className="muted">Thinking…</span>}
      </div>
      {status && (
        <div className="local-status">
          {status.kind === "queued" && <span>Queued — will send when reconnected</span>}
          {status.kind === "sending" && <span>Sending…</span>}
          {status.kind === "accepted" && <span>Sent</span>}
          {status.kind === "failed" && (
            <>
              <span className="error-text">Failed: {status.error}</span>
              <button className="text-button" onClick={() => jc.retryMessage(message.id)}>Retry</button>
              <button className="text-button danger" onClick={() => jc.discardMessage(message.id)}>Delete</button>
            </>
          )}
        </div>
      )}
    </article>
  );
}

function PermissionCard({
  request,
  jc,
}: {
  request: PermissionRequest;
  jc: JustConnect;
}) {
  const reply = (value: string) =>
    void jc.sendCommand("permission.reply", { requestID: request.id, reply: value });
  return (
    <div className="prompt-card permission-card">
      <div className="prompt-title"><Icon name="bolt" size={16} /> {request.title ?? `Allow ${request.kind}?`}</div>
      {request.patterns && request.patterns.length > 0 && (
        <code className="prompt-detail">{request.patterns.join("\n")}</code>
      )}
      <div className="prompt-actions">
        <button className="small-button primary" onClick={() => reply("once")}>Allow once</button>
        <button className="small-button" onClick={() => reply("always")}>Always allow</button>
        <button className="small-button danger" onClick={() => reply("reject")}>Deny</button>
      </div>
    </div>
  );
}

function QuestionCard({
  request,
  jc,
}: {
  request: QuestionRequest;
  jc: JustConnect;
}) {
  const [selected, setSelected] = useState<Record<number, string[]>>({});
  const [custom, setCustom] = useState<Record<number, string>>({});

  const toggle = (index: number, label: string, multiple: boolean) => {
    const current = selected[index] ?? [];
    const next = multiple
      ? current.includes(label) ? current.filter((item) => item !== label) : [...current, label]
      : [label];
    setSelected({ ...selected, [index]: next });
  };

  const submit = () => {
    const answers = request.questions.map((question, index) => {
      const chosen = selected[index] ?? [];
      const typed = custom[index]?.trim() ?? "";
      return typed ? [typed] : chosen;
    });
    void jc.sendCommand("question.reply", { requestID: request.id, answers });
  };

  return (
    <div className="prompt-card question-card">
      <div className="prompt-title"><Icon name="info" size={16} /> {request.questions[0]?.header ?? "Question"}</div>
      {request.questions.map((question, index) => (
        <div className="question" key={`${request.id}-${index}`}>
          <p className="question-text">{question.question}</p>
          <div className="option-list">
            {question.options.map((option) => {
              const active = (selected[index] ?? []).includes(option.label);
              return (
                <button
                  key={option.label}
                  className={`option-button ${active ? "active" : ""}`}
                  onClick={() => toggle(index, option.label, Boolean(question.multiple))}
                >
                  {option.label}
                  {option.description && <small>{option.description}</small>}
                </button>
              );
            })}
          </div>
          {question.custom && (
            <input
              className="custom-input"
              placeholder="Your answer…"
              value={custom[index] ?? ""}
              onChange={(event) => setCustom({ ...custom, [index]: event.target.value })}
            />
          )}
        </div>
      ))}
      <div className="prompt-actions">
        <button className="small-button primary" onClick={submit}><Icon name="check" size={14} /> Submit</button>
        <button
          className="small-button danger"
          onClick={() => void jc.sendCommand("question.reject", { requestID: request.id })}
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

export function MessageList({ jc }: { jc: JustConnect }) {
  const sessionID = jc.state.selectedSessionID;
  const view = sessionID ? jc.state.sessionStates[sessionID] : undefined;
  const scrollRef = useRef<HTMLDivElement>(null);
  const messageCount = view?.messages.length ?? 0;
  const lastMessage = view?.messages[view.messages.length - 1];
  const lastLength = lastMessage?.parts.reduce(
    (sum, part) => sum + ("text" in part ? part.text.length : 0),
    0,
  ) ?? 0;

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messageCount, lastLength, sessionID]);

  if (!sessionID) {
    return (
      <div className="empty-chat">
        <Icon name="terminal" size={42} />
        <h2>No session selected</h2>
        <p>Start a new chat or pick one from the sidebar.</p>
      </div>
    );
  }

  const status = view?.status ?? "idle";

  return (
    <div className="message-scroll" ref={scrollRef}>
      <div className="message-list">
        {view?.messages.map((message) => <MessageView key={message.id} message={message} jc={jc} />)}

        {view?.permissions.map((request) => (
          <PermissionCard key={request.id} request={request} jc={jc} />
        ))}
        {view?.questions.map((request) => (
          <QuestionCard key={request.id} request={request} jc={jc} />
        ))}

        {status !== "idle" && (
          <div className="status-row">
            {status === "busy" && <><span className="spinner" /> Working…</>}
            {status === "retry" && <><Icon name="refresh" size={14} /> Retrying… {view?.statusMessage ?? ""}</>}
            {status === "error" && (
              <span className="error-text"><Icon name="info" size={14} /> {view?.error ?? "Something went wrong."}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
