# justconnect

[![CI](https://github.com/utachicodes/justconnect/actions/workflows/ci.yml/badge.svg)](https://github.com/utachicodes/justconnect/actions/workflows/ci.yml)
[![Web](https://img.shields.io/badge/web-justconnect.utachi.website-000000?logo=vercel&logoColor=white)](https://justconnect.utachi.website)
[![npm](https://img.shields.io/npm/v/justconnect?logo=npm&logoColor=white)](https://www.npmjs.com/package/justconnect)
[![Node](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Bun](https://img.shields.io/badge/bun-1.4.5-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Remote control for OpenCode. Run a small bridge next to it, pair a device with a six-digit code, and keep the same session from a browser anywhere. More agents are coming.

```text
  browser / PWA            cloud relay              your machine
 +----------------+      +----------------+      +----------------------+
 |  web client    | <--> |  rooms         | <--> |  justconnect bridge  |
 |  pure reducer  |  WS  |  pairing       |  WS  |  adapter             |
 |  optimistic UI |      |  event replay  |      |  OpenCode / CLI      |
 +----------------+      +----------------+      +----------------------+
```

The bridge dials out to the relay, so the agent machine needs no inbound port and no LAN discovery.

## Quickstart

Requirements: Node 20+ and OpenCode running (`opencode` in any project).

```bash
npx justconnect
```

That is the whole setup. The bridge:

- finds the OpenCode server OpenCode is already running (URL and password are read from OpenCode's own `service.json`), and
- dials the public relay at `wss://jc-relay.utachi.website/ws`.

Prefer a permanent command? Install it globally:

```bash
npm install -g justconnect
justconnect
```

It prints a code:

```
  justconnect  ·  OpenCode  ·  code 482915

  Open https://justconnect.utachi.website and enter the code above.
  Leave this running. Codes refresh automatically. Ctrl-C to stop.
```

Enter the code in the browser once and the device stays paired. The agent works in the directory you started the bridge from, like `opencode` itself; pass `--dir` to point it elsewhere.

Run from a checkout instead of npx:

```bash
bun install
bun run build
bun run dev:bridge -- --adapter opencode
```

To try the full flow without installing an agent, use the generic CLI adapter. It echoes stdin and is useful for smoke tests.

```bash
justconnect --adapter generic
```

### Advanced

Everything below is optional; the defaults above are meant to just work. These examples assume `justconnect` is installed globally — use `npx justconnect` instead when running it ad hoc.

```bash
justconnect --relay ws://localhost:8787/ws   # self-hosted relay
justconnect --server http://127.0.0.1:4096   # explicit OpenCode server
justconnect --password ...                   # explicit OpenCode password
justconnect --dir ~/code/project             # working directory
```

Environment equivalents: `JUSTCONNECT_RELAY`, `JUSTCONNECT_WEB`, `JUSTCONNECT_CONFIG`, `OPENCODE_SERVER`, `OPENCODE_SERVER_PASSWORD`.

OpenCode v1 servers are detected too. OpenCode v2 replaced questions with forms, which the adapter does not map yet; permissions are supported.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `/` | Focus the composer |
| `n` | New session |
| `Enter` | Send the message in the composer |
| `Shift+Enter` | New line in the composer |

`/` and `n` only fire when focus is outside a text field, input, or select, and without Ctrl, Alt, or Cmd (`n` also requires no Shift). While the agent is busy, the send button becomes a stop button; click it to stop the current turn. There is no `Esc` shortcut for stopping.

The composer also has a mic button for voice dictation (shown only where the browser supports speech recognition; see [`docs/voice.md`](docs/voice.md)) and a Factory chip row for one-tap factory commands, which open a confirmation sheet before anything is sent (see [`docs/factory.md`](docs/factory.md)).

## Packages

Only `justconnect` is published to npm. The `@justconnect/*` packages are internal workspace packages used to build it.

| Path | Package | Role |
| --- | --- | --- |
| `packages/protocol` | `@justconnect/protocol` | Vendor-neutral events, commands, snapshots, WebSocket envelopes. |
| `packages/core` | `@justconnect/core` | Pure reducer, per-session state, adapter interface, backoff. Shared by bridge and web. |
| `packages/bridge` | `justconnect` | The `justconnect` CLI: config, relay client, command dispatch. |
| `packages/adapter-opencode` | `@justconnect/adapter-opencode` | OpenCode REST and SSE adapter. |
| `packages/adapter-cli` | `@justconnect/adapter-cli` | Line-oriented CLI adapter with Codex, Aider, and Gemini presets. |
| `services/relay` | `@justconnect/relay` | Pairing codes, rooms, event replay, command routing, heartbeats. |
| `apps/web` | `@justconnect/web` | Installable PWA client. |
| `apps/ios` | | Planned native client. See `apps/ios/README.md`. |

## Protocol

Vendor specifics stay in adapters. Everything downstream speaks one neutral protocol.

- Events, bridge to relay to clients: `session.upsert`, `message.upsert`, `part.upsert`, `part.delta`, `permission.ask`, `question.ask`, `status.change`, `error`, `log`.
- Commands, clients to bridge: `session.create`, `message.send`, `message.abort`, `permission.reply`, `question.reply`. Each command has a correlation id and returns a result.
- Snapshot: an authoritative projection with a sequence number, replayed to new or reconnecting viewers, followed by newer events.

Messages are mutable projections, not append-only logs. Parts are upserted, delta-updated, and removed by id. Sessions carry their own status separately from connection state. Unknown events are logged and ignored so newer bridges remain compatible with older clients.

## Adding an adapter

Implement the `Adapter` interface from `@justconnect/core`, then pass a path to `--adapter`.

```bash
npx justconnect --adapter /absolute/path/to/my-adapter.js
```

An adapter exposes `start(ctx)`, `stop()`, session and message methods, and calls `ctx.emit("part.delta", ...)` as the agent streams. See [`docs/adapters.md`](docs/adapters.md) for the guide and a skeleton.

## Deployment

The web PWA is deployed on Vercel at `justconnect.utachi.website`. The relay runs as a Docker container on a VPS behind a TLS terminating Caddy edge at `jc-relay.utachi.website`.

```bash
# local relay
docker compose up -d relay

# local web build pointed at a relay
VITE_RELAY_URL=wss://relay.example.com/ws bun run --cwd apps/web build

# bridge pointed at a relay
justconnect --relay wss://relay.example.com/ws --adapter opencode
```

`GET /health` is public. `GET /rooms` is disabled (404) unless `ADMIN_TOKEN` is set; when set, it requires `Authorization: Bearer <ADMIN_TOKEN>`, because it lists environment names, platforms and activity. Pairing codes, bridge tokens, and viewer tokens are random 192-bit values, shortened to six digits for typing and limited by expiry. The relay never stores agent credentials.

For multiple relay instances, replace the in-memory `RoomRegistry` with a Redis-backed implementation using the same interface. See [`deploy/README.md`](deploy/README.md) for the VPS and Vercel setup.

## Security notes

- A pairing code is short-lived and bound to a bridge token. A viewer receives a long bearer token on pair and uses it to resume.
- While a bridge is connected it re-announces itself before the code expires, so the printed code keeps working without restarts. Stop the bridge and the code lapses.
- Bridge config at `~/.config/justconnect/bridge.json` holds the bridge token and is written with `0600`.
- The bridge stores no agent credentials: the OpenCode URL and password are read from OpenCode's own state file at start-up and never persisted by justconnect.
- Use `wss://` in production. The relay does not terminate TLS itself.
- The bridge is outbound only, so no inbound firewall rules or LAN discovery are needed.
- CLI adapters run the agent with the bridge process environment and permissions. Run the bridge as the user who normally runs the agent.

## Tests

```bash
bun run test      # reducer, room lifecycle, live relay WebSocket flow
bun run build  # typecheck and compile every workspace
```

## Roadmap

See [TODO.md](TODO.md) for the full list. Near-term:

- [ ] Voice and text input in any language (Wolof, Hausa, Bambara, and more)
- [ ] iOS client reusing `@justconnect/protocol` with Swift Codable types
- [ ] Redis-backed rooms for horizontal relay scaling
- [ ] Push notifications when an agent asks a question
- [ ] Resume token rotation and per-device revocation UI
