# AGENTS.md - justconnect

## Project shape
- Bun workspace (migrated from pnpm; `bun.lock` is the lockfile), ESM, TypeScript with `NodeNext` for Node packages and `Bundler` for the web app.
- `@justconnect/protocol` is the only shared wire contract. Never put vendor-specific fields in it.
- `@justconnect/core` is the shared pure state layer. It must stay free of I/O, timers, `WebSocket`, and React.
- Node packages import each other with explicit `.js` extensions in source (NodeNext).

## Commands
- `bun install`, `bun run build`, `bun run test` (`bunx tsc -b` for typecheck, `bun run lint` for eslint).
- Run locally: `bun run dev:relay`, `bun run dev:bridge -- --adapter opencode`, `bun run dev:web`.
- Build bridge dependencies together (`bun run build`); building only the bridge leaves stale adapter dist files. Publishing still uses `npm publish` (provenance), see the root `release` script.

## House rules
- **Pure reducer**: `applyEvent` and `applySnapshot` in `packages/core/src/reducer.ts` take state + input and return state. No `fetch`, no `setTimeout`, no logging, no globals.
- **Per-session state**: events are routed by session id. Do not mutate the published/React state directly - go through `apply`/`updateSession`.
- **Mutable projections**: messages and parts are upserted, delta'd, and removed by id. Never treat the transcript as append-only.
- **Connection state is separate from session status**: `status.change` describes an agent turn; relay pairing/resume is a client concern.
- **Optimistic sends**: local messages carry `localSendStatus` + `pendingSends` so offline queue and retry work without re-reading the composer.
- **Forward compatibility**: unknown events are logged and ignored, never fatal. Add new event variants to the protocol union and handle them exhaustively in the reducer.
- **Adapters own vendor quirks**: SSE payload shapes, header names, permission reply paths, and data URLs belong in adapters, never in core or the web client.

## Wire invariants
- A socket declares its role with its first frame: `bridge.hello`, `pair`, or `resume`.
- Every event has a monotonic `seq`; snapshots carry `seq`, and replay only contains events newer than it.
- Command results are correlated by `id` and returned to the viewer that issued the command.
- A reconnecting bridge sends a fresh snapshot; the relay forwards it to already-paired viewers.

## Voice dictation
- Pure segment/interim helpers + language resolution live in `packages/core/src/dictation.ts` (no browser APIs). The web hook `apps/web/src/useDictation.ts` owns the `SpeechRecognition` lifecycle (feature-detect `SpeechRecognition`/`webkitSpeechRecognition`; hide mic when unsupported). Composer commits finals via `appendFinal`, previews via `withInterim`. See `docs/voice.md`.

## Factory commands
- `packages/core/src/factory.ts` holds pure prompt templates for the OPENSOURCE software factory (loop-day, triage, research-sweep, verify-all, swarm-issues, ship-check) with per-repo scopes. The web `FactoryBar` expands scope → prompt preview → confirm sheet → normal `message.send`. No protocol additions: templates are data, expansion is pure, the receiving session resolves the workspace files. Templates mirror `OPENSOURCE/.opencode/commands/` (single source; `loop-day` = FACTORY DAY) — keep in sync manually, tests guard shape not wording. See `docs/factory.md`.

## Testing
- Reducer tests live beside `packages/core/src/reducer.ts`.
- Room lifecycle tests live beside `services/relay/src/room.ts`.
- The live WebSocket path is exercised by `services/relay/src/relay.test.ts`.
- Keep tests Node-only and under 15 seconds.
