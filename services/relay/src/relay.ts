import { createServer, type Server } from "node:http";
import express, { type Express } from "express";
import { WebSocket, WebSocketServer } from "ws";
import {
  isObject,
  parseEnvelope,
  type BridgeToRelay,
  type Event,
  type RelayToBridge,
  type RelayToViewer,
  type ViewerToRelay,
} from "@justconnect/protocol";
import {
  RoomRegistry,
  type Room,
  type RoomOptions,
} from "./room.js";

export interface RelayOptions extends RoomOptions {
  port: number;
  host: string;
  adminToken?: string;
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
    if (options.adminToken && req.header("authorization") !== `Bearer ${options.adminToken}`) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    // Never leak pairing codes or tokens here.
    res.json(registry.list());
  });

  function broadcastViewers(room: Room, envelope: RelayToViewer, except?: WebSocket): void {
    for (const socket of room.viewers.values()) {
      if (socket !== except) send(socket as WebSocket, envelope);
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
      case "snapshot":
        if (!isObject(raw.snapshot) || typeof raw.snapshot.seq !== "number") {
          return error(client.ws, "Malformed snapshot.");
        }
        registry.applySnapshot(room, raw.snapshot);
        // The bridge may have reconnected after events were missed. Give
        // already-paired viewers the authoritative state as well.
        broadcastViewers(room, { t: "snapshot", snapshot: raw.snapshot });
        break;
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

  function handleViewer(client: Client, raw: ViewerToRelay): void {
    const room = client.room;
    if (!room) return error(client.ws, "Viewer is not paired.");
    switch (raw.t) {
      case "command": {
        if (!room.bridge || room.offline) {
          return send(client.ws, {
            t: "result",
            result: { id: raw.command.id, ok: false, error: "Bridge is offline." },
          });
        }
        commandOwners.set(ownerKey(room.id, raw.command.id), client.token!);
        send(room.bridge as WebSocket, { t: "command", command: raw.command });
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
      const envelope = parseEnvelope(data.toString());
      if (!envelope) return error(ws, "Malformed message.");

      if (client.role === null) {
        if (envelope.t === "bridge.hello") {
          let room;
          try {
            ({ room } = registry.registerBridge(envelope.code, envelope.token, envelope.agent));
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
            const { room } = registry.registerBridge(envelope.code, envelope.token, envelope.agent);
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
