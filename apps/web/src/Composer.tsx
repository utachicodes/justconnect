import { useCallback, useEffect, useRef, useState } from "react";
import {
  DICTATION_LANGUAGES,
  REPLY_LANGUAGES,
  appendFinal,
  messageLanguageTag,
  replyLanguageTag,
  withInterim,
  type FilePart,
} from "@justconnect/core";
import { FactoryBar } from "./FactoryBar.js";
import { Icon } from "./icons.js";
import { useDictation } from "./useDictation.js";
import type { JustConnect } from "./useJustConnect.js";

const DICTATION_LANG_KEY = "justconnect.dictationLang";
const REPLY_LANG_KEY = "justconnect.replyLang";
const REPLY_LANG_OTHER_KEY = "justconnect.replyLangOther";

/**
 * The stored choice. Before the picker existed, the dictation language doubled
 * as the reply hint, so it seeds the first value.
 */
function initialReplyLang(): string {
  const stored = localStorage.getItem(REPLY_LANG_KEY);
  if (stored !== null) return REPLY_LANGUAGES.some((lang) => lang.id === stored) ? stored : "auto";
  const tag = messageLanguageTag(localStorage.getItem(DICTATION_LANG_KEY) ?? "");
  if (!tag) return "auto";
  return REPLY_LANGUAGES.some((lang) => lang.id === tag) ? tag : "auto";
}

function toDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function Composer({
  jc,
  model,
  provider,
  modelName,
  onPickModel,
}: {
  jc: JustConnect;
  model?: string;
  provider?: string;
  modelName: string;
  onPickModel: () => void;
}) {
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<FilePart[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const sessionID = jc.state.selectedSessionID;
  const busy = jc.state.sessionStates[sessionID ?? ""]?.status === "busy";

  // Pressing "/" anywhere outside a text field focuses the composer.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "/" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.defaultPrevented
      ) {
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) {
          return;
        }
      }
      event.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const [dictationLang, setDictationLang] = useState<string>(
    () => localStorage.getItem(DICTATION_LANG_KEY) ?? DICTATION_LANGUAGES[0]!.id,
  );
  const appendDictation = useCallback((segment: string) => {
    setText((current) => appendFinal(current, segment));
  }, []);
  const dictation = useDictation(appendDictation, dictationLang);
  const cycleDictationLang = () => {
    const ids = DICTATION_LANGUAGES.map((lang) => lang.id);
    const next = ids[(ids.indexOf(dictationLang) + 1) % ids.length]!;
    setDictationLang(next);
    localStorage.setItem(DICTATION_LANG_KEY, next);
  };
  const dictationLanguage = DICTATION_LANGUAGES.find((lang) => lang.id === dictationLang);

  const [replyLang, setReplyLang] = useState(initialReplyLang);
  const [replyOther, setReplyOther] = useState(() => localStorage.getItem(REPLY_LANG_OTHER_KEY) ?? "");
  const replyTag = replyLanguageTag(replyLang, replyOther);
  // Persist the seeded value too, so a later dictation change can't move it.
  useEffect(() => {
    localStorage.setItem(REPLY_LANG_KEY, replyLang);
    localStorage.setItem(REPLY_LANG_OTHER_KEY, replyOther);
  }, [replyLang, replyOther]);

  const send = () => {
    dictation.stop();
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return;
    void jc.sendMessage(trimmed, attachments, model, provider, replyTag);
    setText("");
    setAttachments([]);
    if (inputRef.current) inputRef.current.style.height = "auto";
  };

  const attach = async (files: FileList | null) => {
    if (!files) return;
    const parts = await Promise.all(
      Array.from(files).map(async (file, index) => ({
        id: `${Date.now()}-${index}`,
        type: "file" as const,
        mime: file.type || "application/octet-stream",
        filename: file.name,
        url: await toDataURL(file),
      })),
    );
    setAttachments((current) => [...current, ...parts]);
  };

  return (
    <div className="composer-wrap">
      <FactoryBar jc={jc} model={model} provider={provider} language={replyTag} />
      <div className="dictation-row">
        <label className="reply-lang">
          Reply in
          <select value={replyLang} onChange={(event) => setReplyLang(event.target.value)}>
            {REPLY_LANGUAGES.map((lang) => (
              <option key={lang.id} value={lang.id}>
                {lang.label}
              </option>
            ))}
          </select>
        </label>
        {replyLang === "other" && (
          <>
            <input
              className="reply-lang-other"
              aria-label="Reply language code"
              placeholder="Code, e.g. ff or pt-BR"
              autoCapitalize="none"
              spellCheck={false}
              value={replyOther}
              onChange={(event) => setReplyOther(event.target.value)}
            />
            {replyOther.trim() !== "" && !replyTag && (
              <span className="dictation-error" role="alert">
                Not a language code, so no language is sent.
              </span>
            )}
          </>
        )}
        {dictation.supported && (
          <>
            <button
              type="button"
              className="dictation-lang"
              onClick={cycleDictationLang}
              aria-label={`Dictation language: ${dictationLanguage?.label}. Tap to change.`}
              title="Dictation language"
            >
              <Icon name="mic" size={13} /> {dictationLanguage?.label}
            </button>
            {dictation.listening && (
              <span className="dictation-status" role="status">
                <span className="dictation-dot" aria-hidden="true" /> Listening… tap the mic to stop
              </span>
            )}
            {dictation.error && (
              <span className="dictation-error" role="alert">
                {dictation.error}
                <button
                  type="button"
                  className="icon-button small"
                  aria-label="Dismiss dictation error"
                  onClick={() => dictation.setError("")}
                >
                  <Icon name="x" size={12} />
                </button>
              </span>
            )}
          </>
        )}
      </div>
      {attachments.length > 0 && (
        <div className="attachment-row">
          {attachments.map((attachment) => (
            <span className="attachment-chip" key={attachment.id}>
              {attachment.mime.startsWith("image/") ? (
                <img src={attachment.url} alt={attachment.filename} />
              ) : (
                <Icon name="paperclip" size={14} />
              )}
              <span>{attachment.filename ?? "file"}</span>
              <button
                className="icon-button small"
                aria-label="Remove attachment"
                onClick={() => setAttachments((current) => current.filter((a) => a.id !== attachment.id))}
              >
                <Icon name="x" size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="composer">
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          onChange={(event) => void attach(event.target.files)}
        />
        <button className="icon-button" aria-label="Attach file" onClick={() => fileRef.current?.click()}>
          <Icon name="paperclip" size={18} />
        </button>
        <textarea
          ref={inputRef}
          className="composer-input"
          rows={1}
          placeholder={dictation.listening ? "Listening… speak now" : "Message your agent"}
          value={withInterim(text, dictation.interim)}
          onChange={(event) => setText(event.target.value)}
          onInput={(event) => {
            const el = event.currentTarget;
            el.style.height = "auto";
            el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              send();
            }
          }}
        />
        {dictation.supported && (
          <button
            type="button"
            className={`icon-button mic-button${dictation.listening ? " listening" : ""}`}
            aria-label={dictation.listening ? "Stop dictation" : "Dictate message"}
            aria-pressed={dictation.listening}
            onClick={dictation.toggle}
          >
            <Icon name="mic" size={18} />
          </button>
        )}
        <button className="model-button" onClick={onPickModel} title="Choose model">
          {modelName} <Icon name="chevron" size={12} />
        </button>
        {busy ? (
          <button
            className="send-button stop"
            aria-label="Stop"
            onClick={() => void jc.sendCommand("message.abort", { sessionID: sessionID! })}
          >
            <Icon name="stop" size={16} />
          </button>
        ) : (
          <button className="send-button" aria-label="Send" onClick={send} disabled={!text.trim() && attachments.length === 0}>
            <Icon name="send" size={16} />
          </button>
        )}
      </div>
    </div>
  );
}
