import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import express, { type Express } from "express";
import { WebSocket, WebSocketServer } from "ws";
import {
  commandId,
  isObject,
  parseEnvelope,
  type BridgeToRelay,
  type Command,
  type Event,
  type RelayToBridge,
  type RelayToViewer,
  type ViewerToRelay,
} from "@justconnect/protocol";
import {
  RoomRegistry,
  type Room,
  type RoomOptions,
  type SocketLike,
} from "./room.js";
import {
  isValidWhatsAppSignature,
  parseWhatsAppCommand,
  parseWhatsAppInbound,
  verifyWhatsAppWebhook,
  WhatsAppTranslator,
  WHATSAPP_HELP_TEXT,
  WHATSAPP_PAIRING_HINT,
  type WhatsAppCommand,
  type WhatsAppInboundMessage,
} from "./whatsapp.js";

/** Constant-time check of an `Authorization: Bearer <token>` header. */
function bearerMatches(header: string | undefined, token: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(header ?? ""), digest(`Bearer ${token}`));
}

export interface WhatsAppOptions {
  verifyToken: string;
  appSecret: string;
  accessToken: string;
  phoneNumberId: string;
  graphVersion?: string;
  /** Outbound sender override (tests); defaults to the Cloud API. */
  sendText?: (to: string, text: string) => Promise<void>;
}

export interface RelayOptions extends RoomOptions {
  port: number;
  host: string;
  adminToken?: string;
  /** When set, registers the WhatsApp webhook routes. See docs/whatsapp.md. */
  whatsapp?: WhatsAppOptions;
}

type Role = "bridge" | "viewer" | null;

interface Client {
  ws: WebSocket;
  role: Role;
  room?: Room;
  token?: string;
  alive: boolean;
}

const send = (ws: WebSocket, envelope: RelayToBridge | RelayToViewer): void => {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(envelope));
};

const error = (ws: WebSocket, message: string): void => send(ws, { t: "error", message });

export interface RelayInstance {
  app: Express;
  server: Server;
  wss: WebSocketServer;
  registry: RoomRegistry;
  listen(): Promise<void>;
  close(): Promise<void>;
}

export function createRelay(options: RelayOptions): RelayInstance {
  const app = express();
  const server: Server = createServer(app);
  const wss = new WebSocketServer({ server, path: "/ws" });
  const registry = new RoomRegistry(options, Date.now);
  const clients = new Set<Client>();
  /** (room id, command id) → viewer token, so results go to the device that asked. */
  const commandOwners = new Map<string, string>();
  const ownerKey = (roomID: string, commandID: string): string => `${roomID}\0${commandID}`;
  const startedAt = Date.now();
  const wa = options.whatsapp;

  app.use((_req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      rooms: registry.size,
      viewers: registry.viewerCount,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    });
  });

  app.get("/rooms", (req, res) => {
    // Fail closed: without a configured admin token the route does not exist.
    if (!options.adminToken) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (!bearerMatches(req.header("authorization"), options.adminToken)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    // Never leak pairing codes or tokens here.
    res.json(registry.list());
  });

  if (wa) {
    app.get("/whatsapp/webhook", (req, res) => {
      const challenge = verifyWhatsAppWebhook(
        req.query as Record<string, string | string[] | undefined>,
        wa.verifyToken,
      );
      if (challenge === null) {
        res.status(403).send("Forbidden");
        return;
      }
      res.status(200).send(challenge);
    });

    app.post(
      "/whatsapp/webhook",
      express.raw({ type: "application/json", limit: "1mb" }),
      (req, res) => {
        const raw: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
        if (!isValidWhatsAppSignature(raw, req.header("x-hub-signature-256"), wa.appSecret)) {
          res.status(401).send("Invalid signature");
          return;
        }
        // Answer first: Meta retries slow webhooks, and processing is local.
        res.status(200).send("ok");
        let payload: unknown;
        try {
          payload = JSON.parse(raw.toString("utf8")) as unknown;
        } catch {
          return;
        }
        for (const message of parseWhatsAppInbound(payload)) {
          if (waSeenMessages.has(message.id)) continue;
          waSeenMessages.add(message.id);
          if (waSeenMessages.size > 1000) {
            const oldest = waSeenMessages.values().next().value;
            if (oldest !== undefined) waSeenMessages.delete(oldest);
          }
          void handleWhatsAppMessage(message).catch((cause) =>
            console.error("WhatsApp message handling failed:", cause),
          );
        }
      },
    );
  }

  function broadcastViewers(room: Room, envelope: RelayToViewer, except?: WebSocket): void {
    for (const socket of room.viewers.values()) {
      if (socket !== except) send(socket as WebSocket, envelope);
    }
  }

  // --- WhatsApp viewer channel (docs/whatsapp.md) ---

  interface WhatsAppBinding {
    token: string;
    translator: WhatsAppTranslator;
    online: boolean;
  }

  /** phone (wa_id) → binding. In-memory like rooms; see docs/whatsapp.md. */
  const waBindings = new Map<string, WhatsAppBinding>();
  /** (room id, command id) → command kind, to render results as texts. */
  const waPendingKinds = new Map<string, WhatsAppCommand["kind"]>();
  const waSeenMessages = new Set<string>();

  async function sendWhatsAppText(to: string, text: string): Promise<void> {
    if (!wa) return;
    if (wa.sendText) {
      await wa.sendText(to, text);
      return;
    }
    const version = wa.graphVersion ?? "v21.0";
    const res = await fetch(
      `https://graph.facebook.com/${version}/${wa.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${wa.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to,
          type: "text",
          text: { body: text },
        }),
      },
    );
    if (!res.ok) {
      console.error(`WhatsApp send to ${to} failed: ${res.status} ${await res.text()}`);
    }
  }

  function handleWhatsAppViewerEnvelope(phone: string, data: string): void {
    const binding = waBindings.get(phone);
    if (!binding) return;
    const envelope = parseEnvelope(data);
    if (!envelope) return;
    if (envelope.t === "result") {
      const room = registry.byViewerToken(binding.token);
      const key = room ? ownerKey(room.id, envelope.result.id) : undefined;
      const kind = key ? waPendingKinds.get(key) : undefined;
      if (key) waPendingKinds.delete(key);
      if (kind) {
        for (const text of binding.translator.renderResult(kind, envelope.result)) {
          void sendWhatsAppText(phone, text).catch((cause) =>
            console.error("WhatsApp send failed:", cause),
          );
        }
      }
      return;
    }
    if (envelope.t === "bridge.offline") {
      const online = !envelope.offline;
      if (online !== binding.online) {
        binding.online = online;
        void sendWhatsAppText(phone, envelope.offline ? "Bridge is offline." : "Bridge is back online.").catch(
          (cause) => console.error("WhatsApp send failed:", cause),
        );
      }
      return;
    }
    if (envelope.t === "event") {
      if (envelope.event.type === "permission.reply") {
        binding.translator.notePermissionReplied(envelope.event.properties.requestID);
      }
      for (const text of binding.translator.handleEvent(envelope.event)) {
        void sendWhatsAppText(phone, text).catch((cause) =>
          console.error("WhatsApp send failed:", cause),
        );
      }
    }
  }

  function makeWhatsAppSocket(phone: string): SocketLike & { readyState: number } {
    return {
      readyState: WebSocket.OPEN,
      send: (data: string) => handleWhatsAppViewerEnvelope(phone, data),
    };
  }

  async function dispatchWhatsApp(
    phone: string,
    binding: WhatsAppBinding,
    room: Room,
    kind: WhatsAppCommand["kind"],
    command: Command,
  ): Promise<void> {
    waPendingKinds.set(ownerKey(room.id, command.id), kind);
    if (!sendCommandToBridge(room, binding.token, command)) {
      waPendingKinds.delete(ownerKey(room.id, command.id));
      await sendWhatsAppText(phone, "Failed: Bridge is offline.");
    }
  }

  async function handleWhatsAppMessage(message: WhatsAppInboundMessage): Promise<void> {
    const phone = message.from;
    const command = parseWhatsAppCommand(message.text);
    const binding = waBindings.get(phone);

    if (!binding) {
      if (command.kind !== "pair") {
        await sendWhatsAppText(phone, WHATSAPP_PAIRING_HINT);
        return;
      }
      const socket = makeWhatsAppSocket(phone);
      try {
        const { room, token } = registry.pair(command.code, socket);
        waBindings.set(phone, { token, translator: new WhatsAppTranslator(), online: true });
        await sendWhatsAppText(
          phone,
          `Paired with ${room.agent?.name ?? "your agent"}. Send /help to see commands.`,
        );
      } catch (cause) {
        await sendWhatsAppText(
          phone,
          `Pairing failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
      return;
    }

    const room = registry.byViewerToken(binding.token);
    if (!room) {
      waBindings.delete(phone);
      await sendWhatsAppText(phone, WHATSAPP_PAIRING_HINT);
      return;
    }

    switch (command.kind) {
      case "help":
        await sendWhatsAppText(phone, WHATSAPP_HELP_TEXT);
        return;
      case "pair":
        await sendWhatsAppText(phone, "Already paired. Send /help to see commands.");
        return;
      case "sessions":
        await dispatchWhatsApp(phone, binding, room, "sessions", {
          id: commandId(),
          type: "session.list",
          properties: {},
        });
        return;
      case "new":
        await dispatchWhatsApp(phone, binding, room, "new", {
          id: commandId(),
          type: "session.create",
          properties: command.title ? { title: command.title } : {},
        });
        return;
      case "stop": {
        const sessionID = room.snapshot?.selectedSessionID;
        if (!sessionID) {
          await sendWhatsAppText(phone, "No active session to stop.");
          return;
        }
        await dispatchWhatsApp(phone, binding, room, "stop", {
          id: commandId(),
          type: "message.abort",
          properties: { sessionID },
        });
        return;
      }
      case "approve":
      case "deny": {
        const requestID = binding.translator.takeLatestPermission();
        if (!requestID) {
          await sendWhatsAppText(phone, "No pending permission request.");
          return;
        }
        const reply = command.kind === "deny" ? "reject" : command.mode;
        await dispatchWhatsApp(phone, binding, room, command.kind, {
          id: commandId(),
          type: "permission.reply",
          properties: { requestID, reply },
        });
        return;
      }
      case "message":
        await dispatchWhatsApp(phone, binding, room, "message", {
          id: commandId(),
          type: "message.send",
          properties: { text: command.text },
        });
        return;
    }
  }

  function handleBridge(client: Client, raw: BridgeToRelay): void {
    const room = client.room;
    if (!room) return error(client.ws, "Bridge is not registered.");
    // Only the currently attached bridge socket may drive the room. A
    // superseded socket (reconnect not yet closed here) would otherwise
    // overwrite the fresh snapshot with stale state.
    if (room.bridge !== client.ws) return;
    switch (raw.t) {
      case "snapshot": {
        if (!isObject(raw.snapshot) || typeof raw.snapshot.seq !== "number") {
          return error(client.ws, "Malformed snapshot.");
        }
        const snapshot = raw.snapshot.environment
          ? raw.snapshot
          : { ...raw.snapshot, environment: room.environment };
        registry.applySnapshot(room, snapshot);
        // The bridge may have reconnected after events were missed. Give
        // already-paired viewers the authoritative state as well.
        broadcastViewers(room, { t: "snapshot", snapshot });
        break;
      }
      case "event": {
        const event = raw.event as Event;
        if (!isObject(event) || typeof event.seq !== "number" || typeof event.type !== "string") {
          return error(client.ws, "Malformed event.");
        }
        // Stale (covered by the snapshot) and duplicate events are dropped
        // from replay and must not be broadcast live either.
        if (!registry.pushEvent(room, event)) break;
        broadcastViewers(room, { t: "event", event }, client.ws);
        break;
      }
      case "result": {
        if (!isObject(raw.result) || typeof (raw.result as Record<string, unknown>).id !== "string") {
          return error(client.ws, "Malformed result.");
        }
        const key = ownerKey(room.id, raw.result.id);
        const owner = commandOwners.get(key);
        // Results are correlated by id and returned only to the viewer that
        // issued the command. An unknown or duplicate id has no issuer in
        // this room — drop it rather than broadcasting it to every viewer.
        if (!owner) break;
        commandOwners.delete(key);
        const socket = room.viewers.get(owner);
        if (socket) send(socket as WebSocket, { t: "result", result: raw.result });
        break;
      }
      case "ping":
        send(client.ws, { t: "bridge.pong", at: raw.at });
        break;
      default:
        error(client.ws, "Unexpected message for a bridge.");
    }
  }

  /** Routes a command to the room's bridge, recording its owner for the result. */
  function sendCommandToBridge(room: Room, token: string, command: Command): boolean {
    if (!room.bridge || room.offline) return false;
    commandOwners.set(ownerKey(room.id, command.id), token);
    send(room.bridge as WebSocket, { t: "command", command });
    return true;
  }

  function handleViewer(client: Client, raw: ViewerToRelay): void {
    const room = client.room;
    if (!room) return error(client.ws, "Viewer is not paired.");
    switch (raw.t) {
      case "command": {
        if (!isObject(raw.command) || typeof (raw.command as Record<string, unknown>).id !== "string") {
          return error(client.ws, "Malformed command.");
        }
        if (!sendCommandToBridge(room, client.token!, raw.command)) {
          return send(client.ws, {
            t: "result",
            result: { id: raw.command.id, ok: false, error: "Bridge is offline." },
          });
        }
        break;
      }
      case "ping":
        send(client.ws, { t: "pong", at: raw.at });
        break;
      default:
        error(client.ws, "Unexpected message for a viewer.");
    }
  }

  function pairViewer(client: Client, room: Room, token: string): void {
    client.role = "viewer";
    client.room = room;
    client.token = token;
    const snapshot = room.snapshot;
    const replay = snapshot
      ? room.replay.filter((event) => event.seq > snapshot.seq)
      : room.replay;
    send(client.ws, {
      t: "paired",
      token,
      roomID: room.id,
      agent: room.agent,
      snapshot,
      replay,
      environment: room.environment,
    });
    send(client.ws, { t: "bridge.offline", offline: room.offline });
  }

  wss.on("connection", (ws) => {
    const client: Client = { ws, role: null, alive: true };
    clients.add(client);

    // A socket must declare its role quickly; otherwise it is untrusted noise.
    const roleTimer = setTimeout(() => {
      if (client.role === null) {
        error(ws, "Role handshake timed out.");
        ws.close();
      }
    }, 10_000);

    ws.on("pong", () => {
      client.alive = true;
    });

    ws.on("message", (data) => {
      try {
        const envelope = parseEnvelope(data.toString());
        if (!envelope) return error(ws, "Malformed message.");

        if (client.role === null) {
        if (envelope.t === "bridge.hello") {
          let room;
          try {
            ({ room } = registry.registerBridge(envelope.code, envelope.token, envelope.agent, envelope.environment));
          } catch (cause) {
            error(ws, cause instanceof Error ? cause.message : "Bridge registration failed.");
            return;
          }
          registry.attachBridge(room, ws);
          client.role = "bridge";
          client.room = room;
          clearTimeout(roleTimer);
          send(ws, {
            t: "bridge.ack",
            roomID: room.id,
            codeExpiresAt: room.expiresAt,
          });
          // A reconnecting bridge may have missed viewer commands; tell it
          // which sessions clients are looking at.
          if (room.snapshot?.selectedSessionID) {
            registry.applySnapshot(room, room.snapshot);
          }
          return;
        }
        if (envelope.t === "pair") {
          try {
            const { room, token } = registry.pair(envelope.code, ws);
            clearTimeout(roleTimer);
            pairViewer(client, room, token);
          } catch (cause) {
            error(ws, cause instanceof Error ? cause.message : "Pairing failed.");
          }
          return;
        }
        if (envelope.t === "resume") {
          try {
            const { room, token } = registry.resume(envelope.token, ws);
            clearTimeout(roleTimer);
            pairViewer(client, room, token);
          } catch (cause) {
            error(ws, cause instanceof Error ? cause.message : "Resume failed.");
          }
          return;
        }
        return error(ws, "Send bridge.hello, pair, or resume first.");
        }

        if (client.role === "bridge") {
        if (envelope.t === "bridge.hello") {
          // A live bridge re-announces itself to extend its pairing code.
          try {
            const { room } = registry.registerBridge(envelope.code, envelope.token, envelope.agent, envelope.environment);
            registry.attachBridge(room, ws);
            client.room = room;
            send(ws, { t: "bridge.ack", roomID: room.id, codeExpiresAt: room.expiresAt });
          } catch (cause) {
            error(ws, cause instanceof Error ? cause.message : "Bridge refresh failed.");
          }
          return;
        }
        handleBridge(client, envelope as BridgeToRelay);
        } else if (client.role === "viewer") {
        if (envelope.t !== "pair" && envelope.t !== "resume") {
          handleViewer(client, envelope as ViewerToRelay);
        }
        }
      } catch {
        error(ws, "Internal relay error.");
      }
    });

    ws.on("close", () => {
      clearTimeout(roleTimer);
      clients.delete(client);
      if (client.role === "bridge" && client.room) {
        // Only detach (and notify viewers) when this socket is still the
        // room's bridge; a late close from a superseded socket is a no-op.
        // Pending command owners are kept so results arriving after a
        // reconnect still route to the viewer that issued them.
        if (registry.detachBridge(client.room, client.ws)) {
          broadcastViewers(client.room, { t: "bridge.offline", offline: true });
        }
      }
      if (client.role === "viewer" && client.room && client.token) {
        // Keep the token resumable for the grace window (mirroring bridge
        // detach) instead of unpairing on every disconnect. Owner entries
        // are likewise kept so a result arriving after resume still
        // reaches only the issuing viewer.
        registry.detachViewer(client.room, client.token, client.ws);
      }
    });

    ws.on("error", () => {
      // 'close' always follows; keep the client set cleanup in one place.
    });
  });

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.alive) {
        client.ws.terminate();
        continue;
      }
      client.alive = false;
      client.ws.ping();
    }
    registry.cleanup();
  }, 30_000);
  heartbeat.unref();

  return {
    app,
    server,
    wss,
    registry,
    listen: (): Promise<void> =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(options.port, options.host, () => {
          server.off("error", reject);
          resolve();
        });
      }),
    close: (): Promise<void> =>
      new Promise((resolve) => {
        clearInterval(heartbeat);
        for (const client of clients) client.ws.terminate();
        wss.close(() => server.close(() => resolve()));
      }),
  };
}
