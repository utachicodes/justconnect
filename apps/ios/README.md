# justconnect iOS (planned)

The web PWA is the first client. A native iOS client can be added later **without changing the bridge or relay**: it only needs to speak the protocol in `packages/protocol`.

## Plan

1. Port the TypeScript types to Swift `Codable` structs/enums with the same discriminators:
   - `Event` cases from `packages/protocol/src/events.ts`
   - `Command` / `CommandResult` from `commands.ts`
   - `Snapshot`, `Session`, `Message`, `Part`, `PermissionRequest`, `QuestionRequest`
   - WebSocket envelopes from `envelope.ts` (`bridge.hello` is server-side only; iOS uses `pair` / `resume` / `command`)
2. Port `applyEvent` / `applySnapshot` from `packages/core/src/reducer.ts` into a pure Swift enum with no I/O - the same house rules apply.
3. Build the UI from the reference app (`hearnadam/remote-control`): `ComputerSelectionView` becomes a pairing screen; `ChatShell`, `MessageViews`, `ToolCallViews`, `SessionsSidebar`, `VoiceInputManager`, and the scroll policy are reusable almost verbatim.
4. Replace `OpenCodeAPI` + `BonjourDiscovery` with a single `RelayClient` using `URLSessionWebSocketTask`. Keep the optimistic queue, per-session caches, and background keepalive from `OpenCodeViewModel`.
5. Store the viewer token in the Keychain (not `UserDefaults`) so resume tokens survive reinstalls only when intended.

## What deliberately does not carry over

- Bonjour discovery and `NSLocalNetworkUsageDescription` - pairing works over the internet.
- `NSAllowsArbitraryLoads` - the relay should be `wss://`.
- OpenCode-specific decoding - that now lives in the bridge adapter.

## Status

Not implemented yet. The shared protocol is the contract; the Swift port should be generated from it and covered by fixture tests using the same JSON payloads as the TypeScript reducer tests.
