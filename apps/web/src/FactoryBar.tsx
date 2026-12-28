import { useState } from "react";
import {
  FACTORY_COMMANDS,
  FACTORY_SCOPES,
  buildFactoryPrompt,
  type FactoryCommand,
} from "@justconnect/core";
import { Icon } from "./icons.js";
import type { JustConnect } from "./useJustConnect.js";

const SCOPE_KEY = "justconnect.factoryScope";

/**
 * One-tap factory commands for the OPENSOURCE software factory.
 *
 * UX contract (phone-first): 44px targets, horizontal chip row, and a
 * confirmation sheet that previews the exact prompt + scope before
 * anything is sent — a loop-day must never fire from a stray tap.
 * The prompt itself is built by the pure core (`buildFactoryPrompt`)
 * and rides the normal optimistic `message.send` path, so offline
 * queueing/retry work without special cases here.
 */
export function FactoryBar({
  jc,
  model,
  provider,
  language,
}: {
  jc: JustConnect;
  model?: string;
  provider?: string;
  /** Composer's reply-language hint. Required: sending without it clears it on OpenCode v2. */
  language: string | undefined;
}) {
  const [active, setActive] = useState<FactoryCommand | null>(null);
  const [scopeID, setScopeID] = useState<string>(
    () => localStorage.getItem(SCOPE_KEY) ?? FACTORY_SCOPES[0]!.id,
  );
  const busy = jc.state.sessionStates[jc.state.selectedSessionID ?? ""]?.status === "busy";

  const pickScope = (id: string) => {
    setScopeID(id);
    localStorage.setItem(SCOPE_KEY, id);
  };

  const send = () => {
    if (!active) return;
    const prompt = buildFactoryPrompt(active.id, scopeID);
    setActive(null);
    if (!prompt) return;
    void jc.sendMessage(prompt, [], model, provider, language);
  };

  const preview = active ? buildFactoryPrompt(active.id, scopeID) : undefined;

  return (
    <>
      <div className="factory-bar" aria-label="Factory commands">
        <span className="factory-label">
          <Icon name="bolt" size={14} /> Factory
        </span>
        <div className="factory-chips">
          {FACTORY_COMMANDS.map((command) => (
            <button
              key={command.id}
              type="button"
              className="factory-chip"
              onClick={() => setActive(command)}
              aria-haspopup="dialog"
            >
              {command.label}
            </button>
          ))}
        </div>
        {busy && <span className="factory-busy" role="status">Agent busy — commands queue behind the current turn</span>}
      </div>

      {active && (
        <div className="sheet-backdrop" onClick={() => setActive(null)}>
          <div
            className="sheet"
            role="dialog"
            aria-modal="true"
            aria-label={`${active.label} command`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="sheet-header">
              <h2>
                <Icon name="bolt" size={15} /> {active.label}
              </h2>
              <button className="icon-button" aria-label="Close" onClick={() => setActive(null)}>
                <Icon name="x" size={18} />
              </button>
            </div>
            <div className="sheet-body factory-sheet">
              <p className="muted">{active.description}</p>
              <label className="factory-scope-label" htmlFor="factory-scope">
                Scope
              </label>
              <select
                id="factory-scope"
                className="factory-scope"
                value={scopeID}
                onChange={(event) => pickScope(event.target.value)}
              >
                {FACTORY_SCOPES.map((scope) => (
                  <option key={scope.id} value={scope.id}>
                    {scope.label}
                  </option>
                ))}
              </select>
              <p className="factory-scope-label">Prompt preview</p>
              <pre className="factory-preview">{preview}</pre>
              <div className="factory-actions">
                <button type="button" className="small-button" onClick={() => setActive(null)}>
                  Cancel
                </button>
                <button type="button" className="small-button primary factory-send" onClick={send}>
                  <Icon name="send" size={14} /> Send to agent
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
