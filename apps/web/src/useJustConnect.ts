import { useCallback, useEffect, useRef, useState } from "react";
import {
  acceptSend,
  addOptimisticMessage,
  applyEvent,
  applySnapshot,
  commandId,
  createBackoff,
  discardLocalMessage,
  emptyClientState,
  normalizeEnvironment,
  normalizePairingCode,
  parseEnvelope,
  removeSavedEnvironment,
  sortEnvironments,
  upsertSavedEnvironment,
  selectSession as selectSessionState,
  setLocalSendStatus,
  type ClientState,
  type Command,
  type CommandType,
  type FilePart,
  type Message,
  type SavedEnvironment,
  type ViewerToRelay,
} from "@justconnect/core";

const TOKEN_KEY = "justconnect.viewerToken";
const ENVIRONMENTS_KEY = "justconnect.environments";

function loadSavedEnvironments(): SavedEnvironment[] {
  try {
    const raw = localStorage.getItem(ENVIRONMENTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: SavedEnvironment[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null) continue;
      const record = entry as Record<string, unknown>;
      const environment = normalizeEnvironment(record.environment);
      if (!environment) continue;
      out.push({
        environment,
        ...(typeof record.token === "string" && record.token
          ? { token: record.token }
          : {}),
        lastSeenAt: typeof record.lastSeenAt === "number" ? record.lastSeenAt : 0,
      });
    }
    return sortEnvironments(out);
  } catch {
    return [];
  }
}

export type ConnectionStatus = "idle" | "pairing" | "connecting" | "connected" | "reconnecting";
export type LogLevel = "debug" | "info" | "warn" | "error";
export interface LogEntry {
  id: string;
  at: number;
  level: LogLevel;
  message: string;
  detail?: string;
}

function defaultRelayURL(): string {
  const configured = import.meta.env.VITE_RELAY_URL as string | undefined;
  if (configured) return configured;
  if (typeof window === "undefined") return "ws://localhost:8787/ws";
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  if (window.location.port === "5173") return `ws://${window.location.hostname}:8787/ws`;
  return `${protocol}//${window.location.host}/ws`;
}

export function useJustConnect() {
  const [relayURL] = useState(defaultRelayURL);
  const [state, setState] = useState<ClientState>(emptyClientState);
  const [status, setStatus] = useState<ConnectionStatus>("idle");
  const [paired, setPaired] = useState(false);
  const [bridgeOffline, setBridgeOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedEnvironments, setSavedEnvironments] = useState<SavedEnvironment[]>(loadSavedEnvironments);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const stateRef = useRef(state);
  const wsRef = useRef<WebSocket | null>(null);
  const tokenRef = useRef<string | null>(localStorage.getItem(TOKEN_KEY));
  const pendingRef = useRef(new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>());
  const backoffRef = useRef(createBackoff());
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const manualClose = useRef(false);
  const flushing = useRef(false);

  const apply = useCallback((next: ClientState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const log = useCallback((level: LogLevel, message: string, detail?: string) => {
    setLogs((current) => [
      ...current.slice(-199),
      { id: commandId(), at: Date.now(), level, message, ...(detail ? { detail } : {}) },
    ]);
  }, []);

  // Stable callback: every captured value is a ref, a state setter, or a
  // stable useCallback (apply/log; relayURL never changes after mount), so
  // callers can invoke connect directly at any time — including child mount
  // effects, which run before this hook's own effects — with no post-commit
  // publication window. Named function expression so the reconnect timer in
  // onclose can recurse via its own name (an arrow self-reference would be
  // a TDZ access and fails react-hooks/immutability).
  const connect = useCallback(function connect(initial?: ViewerToRelay) {
    if (manualClose.current) return;
    if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
    const ws = new WebSocket(relayURL);
    wsRef.current = ws;
    setStatus(initial?.t === "pair" ? "pairing" : tokenRef.current ? "connecting" : "idle");

    ws.onopen = () => {
      if (initial) ws.send(JSON.stringify(initial));
      else if (tokenRef.current) ws.send(JSON.stringify({ t: "resume", token: tokenRef.current }));
      else {
        ws.close();
        setStatus("idle");
      }
    };

    ws.onmessage = (event) => {
      const envelope = parseEnvelope(String(event.data));
      if (!envelope) return;
      switch (envelope.t) {
        case "paired": {
          tokenRef.current = envelope.token;
          localStorage.setItem(TOKEN_KEY, envelope.token);
          const environment = normalizeEnvironment(
            envelope.environment ?? envelope.snapshot?.environment ?? envelope.agent?.environment,
          );
          if (environment) {
            setSavedEnvironments((current) => {
              const next = upsertSavedEnvironment(current, {
                environment,
                token: envelope.token,
                lastSeenAt: Date.now(),
                online: envelope.snapshot !== null,
              });
              localStorage.setItem(ENVIRONMENTS_KEY, JSON.stringify(next));
              return next;
            });
          }
          setPaired(true);
          let next = envelope.snapshot
            ? applySnapshot(stateRef.current, envelope.snapshot)
            : stateRef.current;
          for (const replayEvent of envelope.replay ?? []) next = applyEvent(next, replayEvent);
          apply(next);
          backoffRef.current.reset();
          setStatus("connected");
          setError(null);
          log("info", `Paired with ${envelope.agent?.name ?? "agent"}`);
          break;
        }
        case "event":
          apply(applyEvent(stateRef.current, envelope.event));
          if (envelope.event.type === "error") {
            setError(envelope.event.properties.message);
          }
          break;
        case "snapshot":
          apply(applySnapshot(stateRef.current, envelope.snapshot));
          break;
        case "result": {
          const pending = pendingRef.current.get(envelope.result.id);
          if (pending) {
            pendingRef.current.delete(envelope.result.id);
            if (envelope.result.ok) pending.resolve(envelope.result.result);
            else pending.reject(new Error(envelope.result.error ?? "Command failed."));
          }
          break;
        }
        case "bridge.offline":
          setBridgeOffline(envelope.offline);
          log(envelope.offline ? "warn" : "info", envelope.offline ? "Agent went offline" : "Agent is back online");
          break;
        case "error": {
          setError(envelope.message);
          log("error", envelope.message);
          if (/expired|pair again/i.test(envelope.message)) {
            tokenRef.current = null;
            localStorage.removeItem(TOKEN_KEY);
            setPaired(false);
            manualClose.current = true;
            ws.close();
            setStatus("idle");
          }
          break;
        }
        default:
          break;
      }
    };

    ws.onclose = () => {
      if (wsRef.current !== ws) return;
      wsRef.current = null;
      for (const pending of pendingRef.current.values()) pending.reject(new Error("Connection closed."));
      pendingRef.current.clear();
      if (!manualClose.current && tokenRef.current) {
        setStatus("reconnecting");
        reconnectTimer.current = setTimeout(() => connect(), backoffRef.current.next());
      } else {
        setStatus("idle");
      }
    };
  }, [apply, log, relayURL]);

  useEffect(() => {
    manualClose.current = false;
    connect();
    return () => {
      manualClose.current = true;
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      wsRef.current?.close();
    };
  }, [connect]);

  const sendCommand = useCallback(<T = unknown>(type: CommandType, properties: unknown): Promise<T> => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Not connected to the relay."));
    }
    return new Promise<T>((resolve, reject) => {
      const id = commandId();
      pendingRef.current.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
      });
      const command = { id, type, properties } as Command;
      ws.send(JSON.stringify({ t: "command", command }));
    });
  }, []);

  const pair = useCallback(
    (code: string) => {
      manualClose.current = false;
      tokenRef.current = null;
      localStorage.removeItem(TOKEN_KEY);
      setError(null);
      setPaired(false);
      wsRef.current?.close();
      connect({ t: "pair", code: normalizePairingCode(code) });
    },
    [connect],
  );

  /** Switches to a previously paired environment by resuming its room
   *  with the token saved on this device. State resets so the previous
   *  environment's sessions never mix into the new one. */
  const switchEnvironment = useCallback(
    (saved: SavedEnvironment) => {
      if (!saved.token) return;
      manualClose.current = false;
      tokenRef.current = saved.token;
      localStorage.setItem(TOKEN_KEY, saved.token);
      setError(null);
      setPaired(false);
      setBridgeOffline(false);
      pendingRef.current.clear();
      apply(emptyClientState());
      wsRef.current?.close();
      connect({ t: "resume", token: saved.token });
    },
    [apply, connect],
  );

  const forgetEnvironment = useCallback((environmentID: string) => {
    setSavedEnvironments((current) => {
      const next = removeSavedEnvironment(current, environmentID);
      localStorage.setItem(ENVIRONMENTS_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const disconnect = useCallback(() => {
    manualClose.current = true;
    if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
    wsRef.current?.close();
    tokenRef.current = null;
    localStorage.removeItem(TOKEN_KEY);
    setPaired(false);
    setBridgeOffline(false);
    setStatus("idle");
    apply(emptyClientState());
  }, [apply]);

  const sendMessage = useCallback(
    async (text: string, attachments: FilePart[] = [], model?: string, provider?: string, language?: string) => {
      let sessionID = stateRef.current.selectedSessionID;
      if (!sessionID) {
        try {
          const created = await sendCommand<{ id: string }>("session.create", {});
          sessionID = created.id;
          apply(selectSessionState(stateRef.current, created.id));
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause));
          return;
        }
      }
      const connected = wsRef.current?.readyState === WebSocket.OPEN;
      const { state: next, message } = addOptimisticMessage(
        stateRef.current,
        sessionID,
        { text, attachments, ...(model ? { model } : {}), ...(provider ? { provider } : {}), ...(language ? { language } : {}) },
        { kind: connected ? "sending" : "queued" },
      );
      apply(next);
      if (!connected) return;
      try {
        const result = await sendCommand<Message>("message.send", {
          sessionID,
          text,
          attachments,
          ...(model ? { model } : {}),
          ...(provider ? { provider } : {}),
          ...(language ? { language } : {}),
        });
        apply(acceptSend(stateRef.current, message.id, result));
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        apply(setLocalSendStatus(stateRef.current, sessionID, message.id, { kind: "failed", error: reason }));
        setError(reason);
      }
    },
    [apply, sendCommand],
  );

  const flushQueue = useCallback(async () => {
    if (flushing.current || wsRef.current?.readyState !== WebSocket.OPEN) return;
    flushing.current = true;
    try {
      for (const [sessionID, view] of Object.entries(stateRef.current.sessionStates)) {
        for (const message of [...view.messages]) {
          const localStatus = view.localSendStatus[message.id];
          const pending = view.pendingSends[message.id];
          if (localStatus?.kind !== "queued" || !pending) continue;
          apply(setLocalSendStatus(stateRef.current, sessionID, message.id, { kind: "sending" }));
          try {
            const result = await sendCommand<Message>("message.send", { ...pending, sessionID });
            apply(acceptSend(stateRef.current, message.id, result));
          } catch (cause) {
            const reason = cause instanceof Error ? cause.message : String(cause);
            apply(setLocalSendStatus(stateRef.current, sessionID, message.id, { kind: "failed", error: reason }));
            break;
          }
        }
      }
    } finally {
      flushing.current = false;
    }
  }, [apply, sendCommand]);

  useEffect(() => {
    if (status === "connected") void flushQueue();
  }, [status, flushQueue]);

  const retryMessage = useCallback(
    (messageID: string) => {
      const sessionID = stateRef.current.selectedSessionID;
      if (!sessionID) return;
      apply(setLocalSendStatus(stateRef.current, sessionID, messageID, { kind: "queued" }));
      void flushQueue();
    },
    [apply, flushQueue],
  );

  const discardMessage = useCallback(
    (messageID: string) => {
      const sessionID = stateRef.current.selectedSessionID;
      if (!sessionID) return;
      apply(discardLocalMessage(stateRef.current, sessionID, messageID));
    },
    [apply],
  );

  const selectSession = useCallback(
    (sessionID: string) => {
      apply(selectSessionState(stateRef.current, sessionID));
      void sendCommand("session.select", { sessionID }).catch(() => undefined);
    },
    [apply, sendCommand],
  );

  const createSession = useCallback(async () => {
    const created = await sendCommand<{ id: string }>("session.create", {});
    apply(selectSessionState(stateRef.current, created.id));
    return created;
  }, [apply, sendCommand]);

  return {
    relayURL,
    state,
    status,
    paired,
    bridgeOffline,
    error,
    logs,
    setError,
    pair,
    switchEnvironment,
    forgetEnvironment,
    savedEnvironments,
    currentEnvironment: state.environment,
    disconnect,
    sendCommand,
    sendMessage,
    retryMessage,
    discardMessage,
    selectSession,
    createSession,
    log,
  };
}

export type JustConnect = ReturnType<typeof useJustConnect>;
