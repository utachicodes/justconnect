import { useState } from "react";
import { Chat } from "./Chat.js";
import { Icon } from "./icons.js";
import { useJustConnect, type JustConnect } from "./useJustConnect.js";

const REPO_URL = "https://github.com/utachicodes/justconnect";

export default function App() {
  const jc = useJustConnect();
  return jc.paired ? <Chat jc={jc} /> : <Landing jc={jc} />;
}

const steps = [
  {
    icon: "terminal" as const,
    title: "Run one command",
    body: "On the machine that runs your agent. It dials out, so there are no ports, no VPN, no firewall rules.",
  },
  {
    icon: "link" as const,
    title: "Type the code",
    body: "The bridge prints six digits. Enter them here once and this browser stays paired.",
  },
  {
    icon: "bolt" as const,
    title: "Keep working",
    body: "Same agent, same session, same files. Stream replies, approve tool calls, send prompts from anywhere.",
  },
];

function Landing({ jc }: { jc: JustConnect }) {
  return (
    <div className="landing">
      <div className="landing-glow glow-a" aria-hidden="true" />
      <div className="landing-glow glow-b" aria-hidden="true" />
      <div className="landing-grid" aria-hidden="true" />

      <header className="landing-top">
        <div className="brand">
          <div className="brand-mark"><Icon name="link" size={16} /></div>
          <div>
            <h1>justconnect</h1>
            <p>Remote control for your coding agent</p>
          </div>
        </div>
        <a className="top-link" href={REPO_URL} target="_blank" rel="noreferrer">
          <Icon name="star" size={14} /> Open source
        </a>
      </header>

      <main className="landing-main">
        <section className="hero">
          <p className="hero-badge">
            <span className="pulse-dot" aria-hidden="true" />
            Works with OpenCode, Codex, Aider and Gemini
          </p>
          <h2 className="hero-title">
            Your coding agent,
            <br />
            <span className="gradient-text">from anywhere.</span>
          </h2>
          <p className="hero-lede">
            Keep the agent where it belongs, on your machine. justconnect streams the live
            session to your phone or another laptop, so you can pick up exactly where you left off.
          </p>

          <ol className="steps">
            {steps.map((step, index) => (
              <li key={step.title} className="step">
                <span className="step-icon"><Icon name={step.icon} size={16} /></span>
                <div>
                  <strong>{step.title}</strong>
                  <p>{step.body}</p>
                </div>
                <span className="step-index">{String(index + 1).padStart(2, "0")}</span>
              </li>
            ))}
          </ol>

          <p className="hero-note">
            <Icon name="info" size={14} />
            The relay only forwards messages. Your code, keys and files never leave your machine.
          </p>
        </section>

        <section className="connect-stack">
          <PairCard jc={jc} />
          <DemoCard />
        </section>
      </main>

      <footer className="landing-footer">
        <span>
          Relay <code>{jc.relayURL}</code>
        </span>
        <a href={REPO_URL} target="_blank" rel="noreferrer">Source</a>
        <span className="footer-dot" aria-hidden="true">·</span>
        <span>Codes refresh while the bridge runs</span>
      </footer>
    </div>
  );
}

function PairCard({ jc }: { jc: JustConnect }) {
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const startCommand = "justconnect";
  const digits = code.replace(/\D/g, "");
  const busy = jc.status === "pairing" || jc.status === "connecting";

  const submit = () => {
    if (digits.length !== 6) return;
    jc.pair(code);
  };

  return (
    <div className="connect-card">
      <div className="connect-head">
        <span className="connect-mark"><Icon name="link" size={18} /></span>
        <div>
          <h2>Connect this device</h2>
          <p>Enter the six digit code from your terminal</p>
        </div>
      </div>

      <label className="sr-only" htmlFor="pairing-code">Pairing code</label>
      <div className="code-row">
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
        <button className="primary-button" onClick={submit} disabled={digits.length !== 6 || busy}>
          {busy ? "Pairing" : "Connect"}
        </button>
      </div>

      <div id="pairing-help" className="connect-status" aria-live="polite">
        {jc.error ? (
          <span className="error-text">{jc.error}</span>
        ) : busy ? (
          <span className="status-line"><span className="spinner" /> Connecting to the relay</span>
        ) : (
          <span className="muted">Codes look like 482 915. Paste or type all six digits.</span>
        )}
      </div>

      <div className="divider"><span>No code yet?</span></div>

      <div className="command-wrap">
        <div className="command-label">
          <span>On the machine running your agent</span>
          <button
            className="icon-button small"
            onClick={() => {
              void navigator.clipboard?.writeText(startCommand);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            }}
            aria-label="Copy command"
          >
            <Icon name={copied ? "check" : "copy"} size={14} />
          </button>
        </div>
        <div className="command-block">
          <span className="command-prefix">$</span> {startCommand}
        </div>
        <p className="command-hint">
          Needs Node 20+ and OpenCode running. It finds OpenCode on its own and prints the code.
        </p>
      </div>
    </div>
  );
}

function DemoCard() {
  return (
    <div className="demo-card" aria-hidden="true">
      <div className="demo-head">
        <span className="demo-agent"><Icon name="bot" size={14} /> OpenCode</span>
        <span className="demo-session">auth-refactor</span>
        <span className="demo-live"><span className="pulse-dot" /> live</span>
      </div>
      <div className="demo-line demo-user">
        <span className="demo-who">You</span>
        <p>Move the session check into middleware and keep the tests green.</p>
      </div>
      <div className="demo-line">
        <span className="demo-who">Agent</span>
        <p>
          Done — 3 files changed. <span className="demo-chip"><Icon name="tool" size={11} /> ran tests</span>{" "}
          <span className="demo-ok">all passing</span>
        </p>
      </div>
    </div>
  );
}
