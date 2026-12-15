# Writing an adapter

An adapter is the only place vendor-specific code belongs. It translates a local agent's API or process into the neutral protocol from `@justconnect/protocol`.

## The contract

```ts
import type { Adapter, AdapterContext } from "@justconnect/core";

export class MyAdapter implements Adapter {
  readonly platform = "myagent";
  readonly name = "My Agent";
  readonly capabilities = {
    sessions: true, history: true, permissions: false, questions: false,
    attachments: false, abort: true, models: false,
  };

  async start(ctx: AdapterContext) {
    this.ctx = ctx;
    // Open your SSE stream / child process. Emit normalized events:
    ctx.emit("part.delta", {
      sessionID: "s1", messageID: "m1", partID: "p1",
      field: "text", delta: "hello",
    });
  }

  async stop() { /* close sockets, kill processes */ }

  async listSessions() { return []; }
  async createSession({ title, directory }) { /* ... */ }
  async archiveSession(id) { /* ... */ }
  async restoreSession(id) { /* unarchive; return the session with archivedAt cleared */ }
  async listMessages(sessionID) { return []; }
  async listModels() { return []; }
  async sendMessage({ sessionID, text, attachments, model, provider, directory }) { /* ... */ }
  async abort(sessionID) { /* ... */ }
  async replyPermission(request, reply) { throw new Error("unsupported"); }
  async replyQuestion(request, answers) { throw new Error("unsupported"); }
  async rejectQuestion(request) { throw new Error("unsupported"); }
  info() { return { platform: this.platform, name: this.name, capabilities: this.capabilities }; }
}
```

Compile it to JS and run:

```bash
npx justconnect --adapter /absolute/path/to/dist/index.js
```

In this checkout, use `bun run dev:bridge -- --adapter /absolute/path/to/dist/index.js` after building.

The module's **default export** must be a class whose constructor receives the bridge config `options` record (so `--dir`, `--server`, etc. can be forwarded).

## Rules

1. **Emit complete messages.** `message.upsert` should carry the full part list you know; `part.upsert` and `part.delta` then refine it. The reducer dedupes by id, so emitting the same message twice is harmless.
2. **Use stable ids.** Message/part ids must be stable across updates so the reducer can upsert rather than append.
3. **Stream with deltas.** For token streaming, emit one `message.upsert` with an empty text part, then `part.delta` events, then a final `message.upsert` with the accumulated text. See `packages/adapter-cli/src/index.ts`.
4. **Report status.** Emit `status.change` with `busy` when a turn starts and `idle` when it ends. `retry` may carry `message`, `attempt`, and `next`.
5. **Permissions and questions are requests, not inline text.** Emit `permission.ask` / `question.ask` and clear them with the matching `reply`/`reject` event. If your CLI cannot support them, set the capability to `false`.
6. **Never throw on unknown vendor events.** Log them at `debug` and keep the stream alive - that is how the OpenCode adapter survives server upgrades.
7. **Archived sessions stay listed.** `archiveSession` flags the session (`archivedAt`); it does not delete it. `restoreSession` clears the flag and returns the restored session. If the platform cannot unarchive, throw a clear error — the bridge surfaces it to the client as the command failure instead of pretending success. (The OpenCode adapter verifies the server actually cleared the archive timestamp, because older v2 servers silently ignore the patch.)
8. **Do not talk to the relay or clients.** The bridge owns the connection; adapters only own the local agent.

## Built-in examples

- `packages/adapter-opencode/src/index.ts` - HTTP + SSE adapter with explicit wire mapping in `wire.ts`.
- `packages/adapter-cli/src/index.ts` - process-spawning adapter with streaming stdout parsing and presets in `presets.ts`.

The CLI adapter is the fastest starting point for a new agent that can be launched as a subprocess. Add a preset to `presets.ts` describing the command and how to map JSON lines to text/tool deltas.
