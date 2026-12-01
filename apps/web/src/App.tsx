import { useState } from "react";
import { Chat } from "./Chat.js";
import { Icon } from "./icons.js";
import { useJustConnect, type JustConnect } from "./useJustConnect.js";

export default function App() {
  const jc = useJustConnect();
  return jc.paired ? <Chat jc={jc} /> : <PairScreen jc={jc} />;
}

function PairScreen({ jc }: { jc: JustConnect }) {
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const startCommand = "justconnect --adapter opencode --relay ws://localhost:8787/ws";

  const submit = () => {
    if (code.replace(/\D/g, "").length !== 6) return;
    jc.pair(code);
  };

  return (
    <div className="pair-screen">
      <div className="pair-card">
        <div className="brand">
          <div className="brand-mark"><Icon name="link" size={26} /></div>
          <div>
            <h1>justconnect</h1>
            <p>Remote control for any AI coding agent</p>
          </div>
        </div>

        <section className="pair-section">
          <label className="section-label" htmlFor="code">Pairing code</label>
          <p className="muted">
            Start the bridge next to your agent, then enter the 6-digit code it prints.
          </p>
          <div className="code-row">
            <input
              id="code"
              className="code-input"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="000000"
              maxLength={7}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/[^\d-]/g, ""))}
              onKeyDown={(event) => event.key === "Enter" && submit()}
            />
            <button className="primary-button" onClick={submit} disabled={code.replace(/\D/g, "").length !== 6 || jc.status === "pairing"}>
              {jc.status === "pairing" ? "Pairing…" : "Connect"}
            </button>
          </div>
          {jc.error && <p className="error-text">{jc.error}</p>}
          {jc.status === "connecting" && <p className="muted">Connecting to relay…</p>}
        </section>

        <section className="pair-section">
          <div className="section-label-row">
            <span className="section-label">On the machine running your agent</span>
            <button
              className="icon-button small"
              onClick={() => {
                void navigator.clipboard?.writeText(startCommand);
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              }}
              aria-label="Copy command"
            >
              <Icon name={copied ? "check" : "copy"} size={15} />
            </button>
          </div>
          <code className="command-block">{startCommand}</code>
          <div className="platform-chips">
            {["opencode", "codex", "aider", "gemini"].map((name) => (
              <span key={name} className="chip">{name}</span>
            ))}
          </div>
        </section>

        <div className="pair-footer">
          <Icon name="info" size={14} />
          <span>Bridge: <code>{jc.relayURL}</code> · codes expire after 15 minutes</span>
        </div>
      </div>
    </div>
  );
}
