import { useState } from "react";
import { Chat } from "./Chat.js";
import { Icon } from "./icons.js";
import { useJustConnect, type JustConnect } from "./useJustConnect.js";

const REPO_URL = "https://github.com/utachicodes/justconnect";

export default function App() {
  const jc = useJustConnect();
  return jc.paired ? <Chat jc={jc} /> : <Landing jc={jc} />;
}

function Landing({ jc }: { jc: JustConnect }) {
  return (
    <div className="landing">
      <header className="landing-top">
        <div className="landing-brand">
          <Icon name="link" size={16} />
          <span>justconnect</span>
        </div>
        <a className="top-link" href={REPO_URL} target="_blank" rel="noreferrer">
          GitHub
        </a>
      </header>

      <main className="landing-main">
        <p className="eyebrow">OpenCode, remotely</p>
        <h1>Your OpenCode session, on any screen.</h1>
        <p className="lede">
          Run the bridge on the machine where OpenCode is working. Pair this browser once with
          the six-digit code it prints, then keep the same session from your phone or another
          laptop. Your code never leaves your machine.
        </p>

        <PairCard jc={jc} />

        <p className="coming-soon">
          OpenCode is supported today. Codex, Aider, Gemini, and more are coming soon.
        </p>
      </main>

      <footer className="landing-footer">
        <span>
          Relay <code>{jc.relayURL}</code>
        </span>
        <span className="footer-sep" aria-hidden="true">/</span>
        <a href={REPO_URL} target="_blank" rel="noreferrer">Source</a>
        <span className="footer-sep" aria-hidden="true">/</span>
        <span>MIT</span>
      </footer>
    </div>
  );
}

function PairCard({ jc }: { jc: JustConnect }) {
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const startCommand = "npx justconnect";
  const digits = code.replace(/\D/g, "");
  const busy = jc.status === "pairing" || jc.status === "connecting";

  const copy = () => {
    void navigator.clipboard?.writeText(startCommand);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const submit = () => {
    if (digits.length !== 6) return;
    jc.pair(code);
  };

  return (
    <section className="pair-card">
      <div className="pair-step">
        <span className="pair-number" aria-hidden="true">1</span>
        <div className="pair-body">
          <div className="pair-head">
            <h2>Run the bridge</h2>
            <span className="pair-hint">Node 20+</span>
          </div>
          <div className="command-row">
            <code><span className="command-prefix">$</span> {startCommand}</code>
            <button className="copy-button" onClick={copy} aria-label="Copy command">
              <Icon name={copied ? "check" : "copy"} size={13} />
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <p className="pair-note">
            Run it where OpenCode is already running. It prints a six-digit code and keeps it fresh.
          </p>
          <p className="pair-alt">
            Or install once with <code>npm i -g justconnect</code>, then run <code>justconnect</code>.
          </p>
        </div>
      </div>

      <div className="pair-step">
        <span className="pair-number" aria-hidden="true">2</span>
        <div className="pair-body">
          <h2>Enter the code</h2>
          <div className="code-row">
            <label className="sr-only" htmlFor="pairing-code">Pairing code</label>
            <input
              id="pairing-code"
              className="code-input"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="000000"
              maxLength={7}
              value={code}
              aria-describedby="pairing-help"
              onChange={(event) => setCode(event.target.value.replace(/[^\d-]/g, ""))}
              onKeyDown={(event) => event.key === "Enter" && submit()}
            />
            <button className="connect-button" onClick={submit} disabled={digits.length !== 6 || busy}>
              {busy ? "Pairing" : "Connect"}
            </button>
          </div>
          <p id="pairing-help" className="pair-status" aria-live="polite">
            {jc.error ? (
              <span className="error-text">{jc.error}</span>
            ) : busy ? (
              <span className="status-line"><span className="spinner" /> Connecting to the relay</span>
            ) : (
              "This device stays paired after the first connection."
            )}
          </p>
        </div>
      </div>

      {jc.savedEnvironments.length > 0 && (
        <div className="pair-step">
          <span className="pair-number" aria-hidden="true">3</span>
          <div className="pair-body">
            <h2>Your environments</h2>
            <p className="pair-note">Machines you paired this browser with. Open one to switch.</p>
            <ul className="env-list">
              {jc.savedEnvironments.map((saved) => (
                <li key={saved.environment.id} className="env-row">
                  <span className="env-name">
                    {saved.environment.name}
                    {saved.environment.platform && (
                      <span className="env-platform"> · {saved.environment.platform}</span>
                    )}
                  </span>
                  <span className="env-actions">
                    <button
                      className="connect-button"
                      disabled={!saved.token || busy}
                      onClick={() => jc.switchEnvironment(saved)}
                    >
                      {saved.token ? "Open" : "Pair again"}
                    </button>
                    <button
                      className="copy-button"
                      onClick={() => jc.forgetEnvironment(saved.environment.id)}
                    >
                      Forget
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
