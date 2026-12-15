# Factory commands from your phone

The composer has a **Factory** chip row (Loop day, Triage, Research sweep,
Verify all, Create issues, Ship check). Tapping a chip opens a confirmation
sheet: pick a scope (all 11 OPENSOURCE repos, or one repo), preview the exact
prompt, then **Send to agent**. Nothing fires on the tap alone.

## How it works

- Templates live in `@justconnect/core` (`packages/core/src/factory.ts`) as
  pure data; the web client expands `{{scope}}` and sends the prompt over the
  normal `message.send` path — optimistic, queued offline, retried like any
  message. No protocol changes, no vendor fields.
- The receiving agent session must run inside the OPENSOURCE workspace for
  the prompts to resolve (`AGENTS.md`, `FACTORY.md`, `loops/LOOP.md`,
  `registry.json`). Start OpenCode there, start the bridge
  (`bun run dev:bridge`), pair the phone, open the session.

## Commands

| Chip | What the agent does |
|---|---|
| Loop day | FACTORY DAY: rounds touching every repo — parallel research → define spec per repo → parallel builders (one beneficial documented PR per repo per round) → independent adversarial testers → merge on green CI → report; repeat until a full round finds nothing beneficial (filler PRs forbidden; `kalangu` merge-commits, `T3MP3ST` fork-only) |
| Triage | Read-only status + ranked queue |
| Research sweep | AI products/X trends, cybersecurity news, competitors — dated + sourced in `research/` |
| Verify all | `scripts/verify.py` gates per repo |
| Create issues | Swarm audits converted into filed GitHub issues |
| Ship check | Pre-ship gates, then ship if green |

GitHub push/merge/issue creation is pre-approved in the workspace config;
every ship still requires green CI and a tester pass. Force-push and
`--no-verify` stay blocked.

These templates mirror the single source in
`OPENSOURCE/.opencode/commands/` (e.g. `loop-day.md` for the FACTORY DAY
definition above); the core templates are the phone-expanded copy. Keep
them in sync manually when a workspace command changes — core tests guard
the shape (command ids, `{{scope}}` substitution, no leftover
placeholder), not the exact wording.
