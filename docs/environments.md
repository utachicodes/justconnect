# Environments

An **environment** is one named bridge endpoint: a machine running one
bridge. A browser can pair with several environments over time (laptop,
build server, home desktop) and switch between them without re-typing a
code each time.

## How identity works

- The bridge generates an environment `id` (UUID) once and persists it
  in its config (`~/.config/justconnect/bridge.json`, mode 0600) next
  to the bridge token, so the id is stable across restarts and never
  derived from a secret.
- The display `name` defaults to the machine hostname (short form) and
  can be set with `--environment-name "<name>"` or
  `JUSTCONNECT_ENVIRONMENT_NAME`. `platform` is the OS platform label.
- Every `bridge.hello` carries the declaration. Older bridges that do
  not send one still work: the relay synthesizes an environment for the
  room (and prefers `agent.environment` when an adapter sets it).

## Relay

A relay room is one environment instance. `RoomRegistry` stores the
declared environment on the room, includes it in room summaries, and
can group rooms by environment (`listEnvironments()`); the admin
endpoint exposes the same grouping. Snapshots are stamped with the
room's environment when the bridge omits it, and the `paired` envelope
carries it so a freshly paired viewer knows where it landed.

## Viewer (web)

- On pairing, the web client saves the environment with its viewer
  resume token in `localStorage` (`justconnect.environments`).
- The landing page lists saved environments under **Your environments**;
  **Open** resumes that room's token (state resets first, so sessions
  from the previous environment never leak into the new one), and
  **Forget** removes the saved entry from this browser.
- The chat sidebar shows the current environment name next to the
  agent name.

Tokens stay on the device that paired; forgetting an environment only
removes the local shortcut. Revoking a paired device is still the
room/token rotation story, unchanged.

## Wire compatibility

All additions are optional fields (`EnvironmentInfo` on `AgentInfo`,
on `bridge.hello`, the `hello` event, `Snapshot`, and `paired`), so
older bridges and viewers keep working against a newer relay and
vice versa.
