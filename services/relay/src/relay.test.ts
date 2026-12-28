import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { isObject, type AnyEnvelope } from "@justconnect/protocol";
import { createRelay, type RelayInstance } from "./relay.js";

const agent = {
  platform: "opencode",
  name: "OpenCode",
  capabilities: {
    sessions: true, history: true, permissions: true, questions: true,
    attachments: true, abort: true, models: true,
  },
};
const token = "c".repeat(48);
const bridgeTokenA = "a".repeat(48);
const bridgeTokenB = "b".repeat(48);
const instances: RelayInstance[] = [];
const sockets: WebSocket[] = [];

function connect(url: string): WebSocket {
  const ws = new WebSocket(url);
  sockets.push(ws);
  return ws;
}

function next(ws: WebSocket, match: (envelope: AnyEnvelope) => boolean, ms = 3000): Promise<AnyEnvelope> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for WebSocket message."));
    }, ms);
    const onMessage = (data: Buffer) => {
      const envelope = JSON.parse(data.toString()) as AnyEnvelope;
      if (!isObject(envelope) || !match(envelope)) return;
      cleanup();
      resolve(envelope);
    };
    const cleanup = () => {
      clearTimeout(timer);
      ws.off("message", onMessage);
    };
    ws.on("message", onMessage);
  });
}

const send = (ws: WebSocket, value: unknown): void => ws.send(JSON.stringify(value));

const hello = (code: string, bridgeToken: string) => ({ t: "bridge.hello", code, token: bridgeToken, agent });

const snap = (seq: number) => ({
  seq, agent, models: [], sessions: [], messages: {}, permissions: [], questions: [], statuses: {},
});

const logEvent = (seq: number, message = `e${seq}`) => ({
  seq, at: seq, type: "log" as const, properties: { level: "info" as const, message },
});

const settle = (ms = 180): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function eventually(predicate: () => boolean, ms = 3000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await settle(10);
  }
  return predicate();
}

function collect(ws: WebSocket) {
  const seen: AnyEnvelope[] = [];
  const onMessage = (data: Buffer) => {
    const envelope = JSON.parse(data.toString()) as AnyEnvelope;
    if (isObject(envelope)) seen.push(envelope);
  };
  ws.on("message", onMessage);
  return { seen, stop: () => ws.off("message", onMessage) };
}

const eventsOf = (seen: AnyEnvelope[]) => seen.flatMap((e) => (e.t === "event" ? [e.event] : []));
const resultsOf = (seen: AnyEnvelope[]) => seen.flatMap((e) => (e.t === "result" ? [e.result] : []));
const snapshotsOf = (seen: AnyEnvelope[]) => seen.flatMap((e) => (e.t === "snapshot" ? [e.snapshot] : []));
const commandsOf = (seen: AnyEnvelope[]) => seen.flatMap((e) => (e.t === "command" ? [e.command] : []));

async function startRelay(): Promise<{ relay: RelayInstance; url: string }> {
  const relay = createRelay({
    port: 0,
    host: "127.0.0.1",
    codeTTLms: 60_000,
    resumeGraceMs: 60_000,
    maxReplay: 100,
    maxViewers: 4,
  });
  instances.push(relay);
  await relay.listen();
  const address = relay.server.address();
  if (!address || typeof address === "string") throw new Error("No TCP address");
  return { relay, url: `ws://127.0.0.1:${address.port}/ws` };
}

async function openSocket(url: string): Promise<WebSocket> {
  const ws = connect(url);
  await new Promise<void>((resolve) => ws.once("open", resolve));
  return ws;
}

async function connectBridge(url: string, code: string, bridgeToken: string): Promise<WebSocket> {
  const bridge = await openSocket(url);
  const ack = next(bridge, (e) => e.t === "bridge.ack");
  send(bridge, hello(code, bridgeToken));
  await ack;
  return bridge;
}

async function pairViewer(url: string, code: string) {
  const viewer = await openSocket(url);
  const pairedPromise = next(viewer, (e) => e.t === "paired");
  send(viewer, { t: "pair", code });
  const paired = await pairedPromise;
  if (paired.t !== "paired") throw new Error("Expected a paired envelope");
  return { viewer, paired };
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const relay of instances.splice(0)) await relay.close();
});

describe("relay WebSocket flow", () => {
  it("pairs a viewer with a bridge and routes events and command results", async () => {
    const relay = createRelay({
      port: 0,
      host: "127.0.0.1",
      codeTTLms: 60_000,
      resumeGraceMs: 60_000,
      maxReplay: 100,
      maxViewers: 4,
    });
    instances.push(relay);
    await relay.listen();
    const address = relay.server.address();
    if (!address || typeof address === "string") throw new Error("No TCP address");
    const url = `ws://127.0.0.1:${address.port}/ws`;

    const bridge = connect(url);
    await new Promise<void>((resolve) => bridge.once("open", resolve));
    const ackPromise = next(bridge, (e) => e.t === "bridge.ack");
    bridge.send(JSON.stringify({ t: "bridge.hello", code: "123456", token, agent }));
    const ack = await ackPromise;
    expect(ack.t).toBe("bridge.ack");

    const viewer = connect(url);
    await new Promise<void>((resolve) => viewer.once("open", resolve));
    const pairedPromise = next(viewer, (e) => e.t === "paired");
    viewer.send(JSON.stringify({ t: "pair", code: "123456" }));
    const paired = await pairedPromise;
    expect(paired.t).toBe("paired");
    if (paired.t !== "paired") return;
    expect(paired.agent?.platform).toBe("opencode");

    const snapshotPromise = next(viewer, (e) => e.t === "snapshot");
    bridge.send(JSON.stringify({
      t: "snapshot",
      snapshot: {
        seq: 1, agent, models: [], sessions: [], messages: {},
        permissions: [], questions: [], statuses: {},
      },
    }));
    const snapshot = await snapshotPromise;
    expect(snapshot.t).toBe("snapshot");

    const event = {
      seq: 2, at: 10, type: "log" as const,
      properties: { level: "info" as const, message: "hello" },
    };
    const forwardedPromise = next(viewer, (e) => "event" in e && e.event?.type === "log");
    bridge.send(JSON.stringify({ t: "event", event }));
    const forwarded = await forwardedPromise;
    expect(forwarded.t).toBe("event");

    const commandPromise = next(bridge, (e) => e.t === "command");
    viewer.send(JSON.stringify({
      t: "command",
      command: { id: "cmd-1", type: "ping", properties: {} },
    }));
    const command = await commandPromise;
    expect(command.t).toBe("command");
    expect(command.command?.id).toBe("cmd-1");

    const resultPromise = next(viewer, (e) => "result" in e && e.result?.id === "cmd-1");
    bridge.send(JSON.stringify({
      t: "result", result: { id: "cmd-1", ok: true, result: { pong: true } },
    }));
    const result = await resultPromise;
    expect(result.t).toBe("result");
    if (result.t === "result") expect(result.result.ok).toBe(true);
  });
  it("carries the bridge-declared environment to paired viewers and stamps snapshots", async () => {
    const { relay, url } = await startRelay();
    const environment = { id: "env-relay-test", name: "Relay Testbox", platform: "linux" };
    const bridge = await openSocket(url);
    sockets.push(bridge);
    const ackPromise = next(bridge, (e) => e.t === "bridge.ack");
    send(bridge, { t: "bridge.hello", code: "654321", token: "e".repeat(48), agent, environment });
    await ackPromise;

    const { viewer, paired } = await pairViewer(url, "654321");
    sockets.push(viewer);
    expect(paired.environment).toEqual(environment);

    const snapshotPromise = next(viewer, (e) => e.t === "snapshot");
    send(bridge, { t: "snapshot", snapshot: snap(1) });
    const stamped = await snapshotPromise;
    if (stamped.t !== "snapshot") throw new Error("Expected a snapshot envelope");
    expect(stamped.snapshot.environment).toEqual(environment);

    const environments = relay.registry.listEnvironments();
    expect(environments).toEqual([{ environment, online: true, rooms: 1 }]);
  });


  describe("GET /rooms", () => {
    async function rooms(adminToken: string | undefined, authorization?: string): Promise<number> {
      const relay = createRelay({
        port: 0,
        host: "127.0.0.1",
        codeTTLms: 60_000,
        resumeGraceMs: 60_000,
        maxReplay: 100,
        maxViewers: 4,
        ...(adminToken ? { adminToken } : {}),
      });
      instances.push(relay);
      await relay.listen();
      const address = relay.server.address();
      if (!address || typeof address === "string") throw new Error("No TCP address");
      const res = await fetch(`http://127.0.0.1:${address.port}/rooms`, {
        headers: authorization ? { authorization } : {},
      });
      return res.status;
    }

    it("is not served when no admin token is configured", async () => {
      expect(await rooms(undefined)).toBe(404);
      expect(await rooms(undefined, "Bearer ")).toBe(404);
    });

    it("rejects a missing or wrong token", async () => {
      expect(await rooms("s3cret")).toBe(401);
      expect(await rooms("s3cret", "Bearer wrong")).toBe(401);
      expect(await rooms("s3cret", "s3cret")).toBe(401);
    });

    it("serves the list with the correct token", async () => {
      expect(await rooms("s3cret", "Bearer s3cret")).toBe(200);
    });
  });

  it("rejects an invalid bridge token without taking the relay down", async () => {
    const relay = createRelay({
      port: 0,
      host: "127.0.0.1",
      codeTTLms: 60_000,
      resumeGraceMs: 60_000,
      maxReplay: 100,
      maxViewers: 4,
    });
    instances.push(relay);
    await relay.listen();
    const address = relay.server.address();
    if (!address || typeof address === "string") throw new Error("No TCP address");
    const url = `ws://127.0.0.1:${address.port}/ws`;

    const bad = connect(url);
    await new Promise<void>((resolve) => bad.once("open", resolve));
    const errorPromise = next(bad, (e) => e.t === "error");
    bad.send(JSON.stringify({ t: "bridge.hello", code: "123456", token: "short", agent }));
    expect((await errorPromise).t).toBe("error");

    // The relay is still serving: a valid hello on the same socket succeeds.
    const ackPromise = next(bad, (e) => e.t === "bridge.ack");
    bad.send(JSON.stringify({ t: "bridge.hello", code: "123456", token, agent }));
    expect((await ackPromise).t).toBe("bridge.ack");
  });

  it("lets a live bridge refresh its pairing code", async () => {
    const relay = createRelay({
      port: 0,
      host: "127.0.0.1",
      codeTTLms: 60_000,
      resumeGraceMs: 60_000,
      maxReplay: 100,
      maxViewers: 4,
    });
    instances.push(relay);
    await relay.listen();
    const address = relay.server.address();
    if (!address || typeof address === "string") throw new Error("No TCP address");
    const url = `ws://127.0.0.1:${address.port}/ws`;

    const bridge = connect(url);
    await new Promise<void>((resolve) => bridge.once("open", resolve));
    const ackPromise = next(bridge, (e) => e.t === "bridge.ack");
    bridge.send(JSON.stringify({ t: "bridge.hello", code: "123456", token, agent }));
    const first = await ackPromise;
    if (first.t !== "bridge.ack") throw new Error("No ack");

    const refreshPromise = next(bridge, (e) => e.t === "bridge.ack");
    bridge.send(JSON.stringify({ t: "bridge.hello", code: "123456", token, agent }));
    const refreshed = await refreshPromise;
    if (refreshed.t !== "bridge.ack") throw new Error("No refresh ack");
    expect(refreshed.roomID).toBe(first.roomID);
    expect(refreshed.codeExpiresAt).toBeGreaterThanOrEqual(first.codeExpiresAt);
  });
});

describe("snapshot/replay invariants", () => {
  it("resumed viewer gets the latest snapshot and only newer, non-duplicate replay events", async () => {
    const { relay, url } = await startRelay();
    const bridge = await connectBridge(url, "111111", bridgeTokenA);
    send(bridge, { t: "snapshot", snapshot: snap(5) });
    send(bridge, { t: "event", event: logEvent(4) }); // at/below snapshot: never replayed
    send(bridge, { t: "event", event: logEvent(6) });
    send(bridge, { t: "event", event: logEvent(7) });
    send(bridge, { t: "event", event: logEvent(6) }); // duplicate delivery of seq 6
    expect(await eventually(
      () => JSON.stringify(relay.registry.byCode("111111")?.replay.map((e) => e.seq)) === "[6,7]",
    )).toBe(true);

    const { viewer, paired } = await pairViewer(url, "111111");
    expect(paired.snapshot?.seq).toBe(5);
    expect(paired.replay.map((e) => e.seq)).toEqual([6, 7]);

    // Disconnect, let the bridge advance, then resume with the same token.
    viewer.terminate();
    expect(await eventually(() => relay.registry.list()[0]?.viewers === 0)).toBe(true);
    send(bridge, { t: "event", event: logEvent(8) });
    send(bridge, { t: "snapshot", snapshot: snap(10) });
    send(bridge, { t: "event", event: logEvent(9) }); // covers nothing new; below snapshot 10
    send(bridge, { t: "event", event: logEvent(11) });
    expect(await eventually(
      () => relay.registry.byCode("111111")?.snapshot?.seq === 10
        && JSON.stringify(relay.registry.byCode("111111")?.replay.map((e) => e.seq)) === "[11]",
    )).toBe(true);

    const resumedSocket = await openSocket(url);
    const inbox = collect(resumedSocket);
    send(resumedSocket, { t: "resume", token: paired.token });
    expect(await eventually(() => inbox.seen.some((e) => e.t === "paired" || e.t === "error"))).toBe(true);
    const resumed = inbox.seen.find((e) => e.t === "paired");
    if (!resumed || resumed.t !== "paired") throw new Error("Expected resume to pair with a snapshot");
    expect(resumed.token).toBe(paired.token);
    expect(resumed.snapshot?.seq).toBe(10);
    // Only events newer than the snapshot — no 6/7/8 replay, no stale 9, no duplicates.
    expect(resumed.replay.map((e) => e.seq)).toEqual([11]);
  });

  it("bridge reconnect broadcasts a fresh snapshot to paired viewers and drops stale replay", async () => {
    const { url } = await startRelay();
    const bridge = await connectBridge(url, "222222", bridgeTokenA);
    const { viewer } = await pairViewer(url, "222222");
    const inbox = collect(viewer);

    send(bridge, { t: "snapshot", snapshot: snap(5) });
    expect(await eventually(() => snapshotsOf(inbox.seen).map((s) => s.seq).join() === "5")).toBe(true);
    send(bridge, { t: "event", event: logEvent(6) });
    send(bridge, { t: "event", event: logEvent(7) });
    expect(await eventually(() => eventsOf(inbox.seen).map((e) => e.seq).join() === "6,7")).toBe(true);

    bridge.terminate();
    expect(await eventually(() => inbox.seen.some((e) => e.t === "bridge.offline" && e.offline))).toBe(true);

    // Same bridge process reconnects and sends a fresh, authoritative snapshot.
    const reconnected = await connectBridge(url, "222222", bridgeTokenA);
    send(reconnected, { t: "snapshot", snapshot: snap(10) });
    expect(await eventually(() => snapshotsOf(inbox.seen).map((s) => s.seq).join() === "5,10")).toBe(true);

    // An event at/below the fresh snapshot must not be replayed live...
    send(reconnected, { t: "event", event: logEvent(8) });
    await settle();
    expect(eventsOf(inbox.seen).map((e) => e.seq)).toEqual([6, 7]);

    // ...while newer events flow, and a newly paired viewer sees no stale replay.
    send(reconnected, { t: "event", event: logEvent(11) });
    expect(await eventually(() => eventsOf(inbox.seen).map((e) => e.seq).join() === "6,7,11")).toBe(true);
    const { paired } = await pairViewer(url, "222222");
    expect(paired.snapshot?.seq).toBe(10);
    expect(paired.replay.map((e) => e.seq)).toEqual([11]);
  });

  it("a superseded bridge socket cannot overwrite fresh state or detach its replacement", async () => {
    const { relay, url } = await startRelay();
    const bridge = await connectBridge(url, "333333", bridgeTokenA);
    const { viewer } = await pairViewer(url, "333333");
    const inbox = collect(viewer);
    send(bridge, { t: "snapshot", snapshot: snap(5) });
    expect(await eventually(() => snapshotsOf(inbox.seen).map((s) => s.seq).join() === "5")).toBe(true);

    // Reconnect on a new socket while the old one is still open (close not yet processed).
    const replacement = await connectBridge(url, "333333", bridgeTokenA);
    const bridgeInbox = collect(replacement);
    send(replacement, { t: "snapshot", snapshot: snap(10) });
    expect(await eventually(() => snapshotsOf(inbox.seen).map((s) => s.seq).join() === "5,10")).toBe(true);

    // Frames from the superseded socket are stale: neither its older snapshot
    // nor its events may reach viewers.
    send(bridge, { t: "snapshot", snapshot: snap(7) });
    send(bridge, { t: "event", event: logEvent(12, "zombie") });
    await settle();
    expect(snapshotsOf(inbox.seen).map((s) => s.seq)).toEqual([5, 10]);
    expect(eventsOf(inbox.seen)).toEqual([]);

    // The old socket finally closes: it must not detach the live replacement
    // (the pairing-time bridge.offline:false frame is expected and ignored).
    bridge.terminate();
    await settle(250);
    expect(inbox.seen.filter((e) => e.t === "bridge.offline" && e.offline)).toEqual([]);
    expect(relay.registry.list()[0]?.online).toBe(true);

    // The replacement is still the room's bridge for commands and events.
    send(viewer, { t: "command", command: { id: "cmd-after", type: "ping", properties: {} } });
    expect(await eventually(() => commandsOf(bridgeInbox.seen).map((c) => c.id).join() === "cmd-after")).toBe(true);
    send(replacement, { t: "event", event: logEvent(13) });
    expect(await eventually(() => eventsOf(inbox.seen).map((e) => e.seq).join() === "13")).toBe(true);
  });

  it("events, snapshots and commands do not leak across rooms", async () => {
    const { url } = await startRelay();
    const bridgeA = await connectBridge(url, "111111", bridgeTokenA);
    const bridgeB = await connectBridge(url, "222222", bridgeTokenB);
    const bridgeAInbox = collect(bridgeA);
    const bridgeBInbox = collect(bridgeB);
    const { viewer: viewerA } = await pairViewer(url, "111111");
    const { viewer: viewerB } = await pairViewer(url, "222222");
    const inboxA = collect(viewerA);
    const inboxB = collect(viewerB);

    send(bridgeA, { t: "snapshot", snapshot: snap(5) });
    send(bridgeA, { t: "event", event: logEvent(6, "room-a") });
    expect(await eventually(() => eventsOf(inboxA.seen).length === 1)).toBe(true);
    await settle(150);
    expect(snapshotsOf(inboxB.seen)).toEqual([]);
    expect(eventsOf(inboxB.seen)).toEqual([]);

    send(bridgeB, { t: "snapshot", snapshot: snap(5) });
    send(bridgeB, { t: "event", event: logEvent(6, "room-b") });
    expect(await eventually(() => eventsOf(inboxB.seen).length === 1)).toBe(true);
    await settle(150);
    expect(eventsOf(inboxA.seen).map((e) => (e.type === "log" ? e.properties.message : ""))).toEqual(["room-a"]);

    send(viewerA, { t: "command", command: { id: "cmd-a", type: "ping", properties: {} } });
    expect(await eventually(() => commandsOf(bridgeAInbox.seen).map((c) => c.id).join() === "cmd-a")).toBe(true);
    await settle(150);
    expect(commandsOf(bridgeBInbox.seen)).toEqual([]);

    send(viewerB, { t: "command", command: { id: "cmd-b", type: "ping", properties: {} } });
    expect(await eventually(() => commandsOf(bridgeBInbox.seen).map((c) => c.id).join() === "cmd-b")).toBe(true);
    expect(commandsOf(bridgeAInbox.seen).map((c) => c.id)).toEqual(["cmd-a"]);
  });

  it("command results go only to the issuing viewer in the same room", async () => {
    const { url } = await startRelay();
    const bridge = await connectBridge(url, "444444", bridgeTokenA);
    const bridgeInbox = collect(bridge);
    const { viewer: viewer1 } = await pairViewer(url, "444444");
    const { viewer: viewer2 } = await pairViewer(url, "444444");
    const inbox1 = collect(viewer1);
    const inbox2 = collect(viewer2);

    send(viewer1, { t: "command", command: { id: "cmd-1", type: "ping", properties: {} } });
    expect(await eventually(() => commandsOf(bridgeInbox.seen).map((c) => c.id).join() === "cmd-1")).toBe(true);
    send(viewer2, { t: "command", command: { id: "cmd-2", type: "ping", properties: {} } });
    expect(await eventually(() => commandsOf(bridgeInbox.seen).map((c) => c.id).join() === "cmd-1,cmd-2")).toBe(true);

    send(bridge, { t: "result", result: { id: "cmd-1", ok: true, result: { for: "viewer1" } } });
    expect(await eventually(() => resultsOf(inbox1.seen).map((r) => r.id).join() === "cmd-1")).toBe(true);
    await settle(150);
    expect(resultsOf(inbox2.seen)).toEqual([]);

    send(bridge, { t: "result", result: { id: "cmd-2", ok: true, result: { for: "viewer2" } } });
    expect(await eventually(() => resultsOf(inbox2.seen).map((r) => r.id).join() === "cmd-2")).toBe(true);
    expect(resultsOf(inbox1.seen).map((r) => r.id)).toEqual(["cmd-1"]);
  });

  it("a result with an unknown id is not broadcast to viewers", async () => {
    const { url } = await startRelay();
    const bridge = await connectBridge(url, "555555", bridgeTokenA);
    const { viewer: viewer1 } = await pairViewer(url, "555555");
    const { viewer: viewer2 } = await pairViewer(url, "555555");
    const inbox1 = collect(viewer1);
    const inbox2 = collect(viewer2);

    send(bridge, { t: "result", result: { id: "never-issued", ok: true, result: { leaked: true } } });
    await settle(200);
    expect(resultsOf(inbox1.seen)).toEqual([]);
    expect(resultsOf(inbox2.seen)).toEqual([]);
  });

  it("command ids are correlated per room, not globally", async () => {
    const { url } = await startRelay();
    const bridgeA = await connectBridge(url, "111111", bridgeTokenA);
    const bridgeB = await connectBridge(url, "222222", bridgeTokenB);
    const bridgeAInbox = collect(bridgeA);
    const bridgeBInbox = collect(bridgeB);
    const { viewer: viewerA } = await pairViewer(url, "111111");
    const { viewer: viewerB } = await pairViewer(url, "222222");
    const inboxA = collect(viewerA);
    const inboxB = collect(viewerB);

    // Both viewers issue a command with the same correlation id, in different rooms.
    send(viewerA, { t: "command", command: { id: "shared-id", type: "ping", properties: {} } });
    expect(await eventually(() => commandsOf(bridgeAInbox.seen).length === 1)).toBe(true);
    send(viewerB, { t: "command", command: { id: "shared-id", type: "ping", properties: {} } });
    expect(await eventually(() => commandsOf(bridgeBInbox.seen).length === 1)).toBe(true);

    send(bridgeA, { t: "result", result: { id: "shared-id", ok: true, result: { room: "a" } } });
    expect(await eventually(() => resultsOf(inboxA.seen).length === 1)).toBe(true);
    await settle(150);
    expect(resultsOf(inboxB.seen)).toEqual([]);

    send(bridgeB, { t: "result", result: { id: "shared-id", ok: true, result: { room: "b" } } });
    expect(await eventually(() => resultsOf(inboxB.seen).length === 1)).toBe(true);
    expect(resultsOf(inboxA.seen).map((r) => r.result)).toEqual([{ room: "a" }]);
    expect(resultsOf(inboxB.seen).map((r) => r.result)).toEqual([{ room: "b" }]);
  });

  it("ignores malformed bridge frames without crashing the relay", async () => {
    const { url } = await startRelay();
    const bridge = await connectBridge(url, "123456", bridgeTokenA);
    const { viewer } = await pairViewer(url, "123456");
    const viewerInbox = collect(viewer);

    // Issue #35 reproduction: a malformed result frame must not crash the relay.
    const err1 = next(bridge, (e) => e.t === "error");
    send(bridge, { t: "result" });
    const e1 = await err1;
    expect(e1.t).toBe("error");
    if (e1.t === "error") expect(e1.message).toMatch(/Malformed result/);

    const err2 = next(bridge, (e) => e.t === "error");
    send(bridge, { t: "result", result: null });
    const e2 = await err2;
    expect(e2.t).toBe("error");

    const err3 = next(bridge, (e) => e.t === "error");
    send(bridge, { t: "result", result: {} });
    const e3 = await err3;
    expect(e3.t).toBe("error");

    const err4 = next(bridge, (e) => e.t === "error");
    send(bridge, { t: "result", result: { id: 1 } });
    const e4 = await err4;
    expect(e4.t).toBe("error");

    // Relay is still alive: normal event flow works after malformed frames.
    const event = logEvent(1, "after-malformed");
    const forwarded = next(viewer, (e) => e.t === "event" && e.event.type === "log");
    send(bridge, { t: "event", event });
    const got = await forwarded;
    expect(got.t).toBe("event");
    expect(eventsOf(viewerInbox.seen).some((ev) => ev.type === "log" && "properties" in ev && (ev as { properties: { message?: string } }).properties.message === "after-malformed")).toBe(true);
  });

  it("ignores malformed viewer command frames without crashing the relay", async () => {
    const { url } = await startRelay();
    const bridge = await connectBridge(url, "654321", bridgeTokenA);
    const bridgeInbox = collect(bridge);
    const { viewer } = await pairViewer(url, "654321");

    const err1 = next(viewer, (e) => e.t === "error");
    send(viewer, { t: "command" });
    const e1 = await err1;
    expect(e1.t).toBe("error");
    if (e1.t === "error") expect(e1.message).toMatch(/Malformed command/);

    const err2 = next(viewer, (e) => e.t === "error");
    send(viewer, { t: "command", command: null });
    const e2 = await err2;
    expect(e2.t).toBe("error");

    const err3 = next(viewer, (e) => e.t === "error");
    send(viewer, { t: "command", command: {} });
    const e3 = await err3;
    expect(e3.t).toBe("error");

    const err4 = next(viewer, (e) => e.t === "error");
    send(viewer, { t: "command", command: { id: 1 } });
    const e4 = await err4;
    expect(e4.t).toBe("error");

    // Relay is still alive: a valid command still reaches the bridge.
    const cmdPromise = next(bridge, (e) => e.t === "command");
    send(viewer, { t: "command", command: { id: "cmd-ok", type: "ping", properties: {} } });
    const cmd = await cmdPromise;
    expect(cmd.t).toBe("command");
    if (cmd.t === "command") expect(cmd.command.id).toBe("cmd-ok");
    expect(commandsOf(bridgeInbox.seen).some((c) => c.id === "cmd-ok")).toBe(true);
  });
});
