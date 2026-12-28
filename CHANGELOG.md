# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security

- Relay `GET /rooms` now fails closed: it answers 404 unless `ADMIN_TOKEN` is
  configured (previously it was open to anyone by default, leaking environment
  names, platforms and activity), and the bearer token is compared in constant
  time. Set `ADMIN_TOKEN` to keep using the endpoint.

### Added

- Reply-language picker in the composer (Auto, English, French, Wolof, Hausa,
  Bambara, or a typed BCP-47 code), remembered per device and independent of
  the dictation language. The OpenCode adapter now turns the hint into an
  agent instruction (v1: `system`; v2: a per-session instruction entry, an
  experimental OpenCode endpoint) without rewriting your message. How well the
  agent writes a given language depends on the model.
- Restore archived sessions from the web sidebar: new `session.restore`
  protocol command and `Session.archivedAt` flag. Archiving now keeps the
  session in the list (flagged) instead of removing it, and the sidebar
  shows a collapsible Archived group with a Restore button per session.
  The CLI adapter restores its in-memory sessions; the OpenCode adapter
  unarchives via `PATCH {archived: false}` (v2) or `{time: {archived: null}}`
  (v1) and verifies the server actually cleared the timestamp — servers
  without archive support surface a clear error instead of a silent no-op.

- Factory command chips in the web composer (PR #1): a chip row for the
  OPENSOURCE factory loop (Loop day, Triage, Research sweep, Verify all,
  Create issues, Ship check). Tapping a chip opens a confirmation sheet to
  pick a scope (all repos or one repo) and preview the exact prompt before
  sending it over the normal `message.send` path. Templates are pure data in
  `packages/core/src/factory.ts`; no protocol changes. See `docs/factory.md`.
- Voice dictation in the composer (PR #2): Siri-style tap-to-talk using the
  Web Speech API, with a live interim preview, a language cycle (Device,
  English, French, Arabic, Wolof), and graceful unsupported/error states.
  Pure helpers live in `packages/core/src/dictation.ts`; the browser hook
  `apps/web/src/useDictation.ts` owns the `SpeechRecognition` lifecycle.
  See `docs/voice.md`.
- GitHub Actions release workflow (`.github/workflows/release.yml`) and this
  changelog with a versioning policy (see below).

### Fixed

- Web a11y: model/settings/debug sheets and the Factory confirm sheet now share
  one `Sheet` dialog (`role="dialog"`, `aria-modal`, labelled by its title,
  Escape to close, focus moved in on open, Tab trapped, focus restored to the
  opener). Session rows are real buttons (Space and Enter both activate; Archive
  is now a sibling, not nested), and Escape closes the mobile sidebar drawer.

## [0.1.2]

Current published version of the bridge package (`packages/bridge`), which is
published to npm as the single bundled `justconnect` package. The private
workspace root package (`package.json`) is separate and remains at `0.1.0`;
every other workspace package is also at `0.1.0`. No earlier release history
is reconstructed here: entries are added going forward, under `[Unreleased]`
first and then moved into a dated version section at release time.

## Versioning policy

- The published version is the `version` field of
  `packages/bridge/package.json` (the npm package `justconnect`). Bump that
  file for a release; the private root package version does not ship.
- Versions follow Semantic Versioning. While the project is pre-1.0, minor
  versions may include breaking changes; patch versions are for fixes.
- A release is tagged `v<version>` (for example `v0.1.3`), matching the
  bridge package version. The release workflow refuses a tag that does not
  match.
- At release time, move the `[Unreleased]` entries into a new
  `## [<version>] - YYYY-MM-DD` section here, then tag.
