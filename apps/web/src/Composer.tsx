import { useRef, useState } from "react";
import type { FilePart } from "@justconnect/core";
import { FactoryBar } from "./FactoryBar.js";
import { Icon } from "./icons.js";
import type { JustConnect } from "./useJustConnect.js";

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

  const send = () => {
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return;
    void jc.sendMessage(trimmed, attachments, model, provider);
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
      <FactoryBar jc={jc} model={model} provider={provider} />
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
          placeholder="Message your agent"
          value={text}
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
