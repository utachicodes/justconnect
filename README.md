# justconnect

[![CI](https://github.com/utachicodes/justconnect/actions/workflows/ci.yml/badge.svg)](https://github.com/utachicodes/justconnect/actions/workflows/ci.yml)
[![Web](https://img.shields.io/badge/web-justconnect.utachi.website-000000?logo=vercel&logoColor=white)](https://justconnect.utachi.website)
[![Node](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![pnpm](https://img.shields.io/badge/pnpm-12.6.0-F9AD00?logo=pnpm&logoColor=white)](https://pnpm.io)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Remote control for any AI coding agent. Run a small bridge next to your agent, pair a device with a six-digit code, and drive the session from a browser anywhere.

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

Requirements: Node 20+, pnpm, and an agent to connect. OpenCode can be used directly, or any line-oriented CLI.

```bash
pnpm install
pnpm -r build

# terminal 1: relay
pnpm dev:relay

# terminal 2: bridge next to the agent
pnpm dev:bridge -- --adapter opencode --server http://127.0.0.1:4096

# terminal 3: web client
pnpm dev:web
```

The bridge prints a code such as `482915`. Open <http://localhost:5173>, enter it, and the device is paired. Codes expire after 15 minutes. The browser keeps a resume token so reloads and network drops reconnect automatically.

OpenCode v2 (`opencode serve`) requires HTTP basic auth. The adapter detects the API version on start; for v2 pass the server password the CLI prints on boot:

```bash
OPENCODE_SERVER_PASSWORD=... justconnect --relay wss://jc-relay.utachi.website/ws --adapter opencode
# or
justconnect --relay ... --adapter opencode --password ...
```

OpenCode v2 replaced questions with forms, which the adapter does not map yet; permissions are supported.

To try the full flow without installing an agent, use the generic CLI adapter. It echoes stdin and is useful for smoke tests.

```bash
pnpm dev:bridge -- --adapter generic
```

## Packages

| Path | Package | Role |
| --- | --- | --- |
| `packages/protocol` | `@justconnect/protocol` | Vendor-neutral events, commands, snapshots, WebSocket envelopes. |
| `packages/core` | `@justconnect/core` | Pure reducer, per-session state, adapter interface, backoff. Shared by bridge and web. |
| `packages/bridge` | `@justconnect/bridge` | The `justconnect` CLI: config, relay client, command dispatch. |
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
justconnect --adapter /absolute/path/to/my-adapter.js
```

An adapter exposes `start(ctx)`, `stop()`, session and message methods, and calls `ctx.emit("part.delta", ...)` as the agent streams. See [`docs/adapters.md`](docs/adapters.md) for the guide and a skeleton.

## Deployment

The web PWA is deployed on Vercel at `justconnect.utachi.website`. The relay runs as a Docker container on a VPS behind a TLS terminating Caddy edge at `jc-relay.utachi.website`.

```bash
# local relay
docker compose up -d relay

# local web build pointed at a relay
VITE_RELAY_URL=wss://relay.example.com/ws pnpm --filter @justconnect/web build

# bridge pointed at a relay
justconnect --relay wss://relay.example.com/ws --adapter opencode
```

`GET /health` is public. `GET /rooms` requires `ADMIN_TOKEN` when it is set. Pairing codes, bridge tokens, and viewer tokens are random 192-bit values, shortened to six digits for typing and limited by expiry. The relay never stores agent credentials.

For multiple relay instances, replace the in-memory `RoomRegistry` with a Redis-backed implementation using the same interface. See [`deploy/README.md`](deploy/README.md) for the VPS and Vercel setup.

## Security notes

- A pairing code is short-lived and bound to a bridge token. A viewer receives a long bearer token on pair and uses it to resume.
- Bridge config at `~/.config/justconnect/bridge.json` holds the bridge token and is written with `0600`.
- Use `wss://` in production. The relay does not terminate TLS itself.
- The bridge is outbound only, so no inbound firewall rules or LAN discovery are needed.
- CLI adapters run the agent with the bridge process environment and permissions. Run the bridge as the user who normally runs the agent.

## Tests

```bash
pnpm test      # reducer, room lifecycle, live relay WebSocket flow
pnpm -r build  # typecheck and compile every workspace
```

## Roadmap

- [ ] iOS client reusing `@justconnect/protocol` with Swift Codable types
- [ ] Redis-backed rooms for horizontal relay scaling
- [ ] Push notifications when an agent asks a question
- [ ] Resume token rotation and per-device revocation UI
- [ ] Richer tool rendering and diff collapsing in the web client
