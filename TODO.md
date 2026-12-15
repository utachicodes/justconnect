# TODO

Next steps for justconnect. Near-term work is multilingual voice and text; release and product items follow.

## Multilingual voice + text

Goal: talk to the agent in any language — starting with Wolof, Hausa, and Bambara — by typing or speaking, and get the reply back in the same language.

Text already travels as UTF-8 through the protocol, so the main gaps are the language hint sent to the agent and speech input/output. Wolof and Bambara use Latin script; Hausa uses Latin and Ajami (Arabic script, right-to-left).

### Text

- [ ] Add a language picker in the composer or settings: Auto, English, French, Wolof, Hausa, Bambara, plus an "other" field.
- [ ] Persist the choice per device and show it in the composer.
- [x] Add an optional `language` field to `message.send` in `@justconnect/protocol`; the web client sends the composer's selected language tag and the bridge forwards it to adapters. Adapters without an instruction channel log and ignore it for now (see next item).
- [ ] Make the agent reply in that language: pass a language instruction to OpenCode when the adapter/model supports it, instead of editing the user's text.
- [ ] Verify rendering for accented Wolof/Bambara characters, Hausa hooked letters (ɓ, ɗ, ƙ), and RTL Ajami.
- [ ] Keep the composer free-form so users can still paste any language or mix languages.
- [ ] Optional: detect the language from typed text and preselect it.

### Voice input

- [x] Device dictation mic (phase 1): Web Speech API in the composer — Siri-style tap-to-talk, live interim preview, language cycle (Device/EN/FR/AR/Wolof), graceful unsupported/error states. See `docs/voice.md`. This covers languages the *device* supports; server ASR below remains the path for Wolof/Bambara/Hausa quality.
- [ ] Spike ASR options that actually support `wol`, `hau`, and `bam`. Browser Web Speech API does not cover Wolof or Bambara; Whisper does not either. Candidates: Meta MMS (`facebook/mms-1b-all`), a hosted African-language ASR provider, or a local sidecar.
- [ ] Benchmark short utterances (greetings, coding requests, approvals) per language before choosing.
- [ ] Add a mic button to the composer with idle, recording, transcribing, and error states, plus cancel and a recording time cap.
- [ ] Record with `MediaRecorder` in the browser and send audio to the relay for transcription; never ship provider API keys to the client.
- [ ] Add an authenticated transcription endpoint to the relay with request size, duration, and rate limits.
- [ ] Do not persist audio by default; discard it immediately after transcription.
- [ ] Offer a local transcription path (`justconnect transcribe` sidecar) for users who do not want audio leaving their machine.
- [ ] Always show the editable transcript before sending; never auto-send a misheard message.
- [ ] Handle mic permission denied, no input device, backgrounded tabs, and iOS PWA/Safari quirks.
- [ ] Document which languages work with which backend, and what leaves the device.

### Voice output (phase 2)

- [ ] Read agent replies aloud with a per-language voice (MMS-TTS, Piper, or a hosted provider; browser `speechSynthesis` only where a real voice exists).
- [ ] Add play/pause, speed, and an auto-read toggle; always keep the text visible.
- [ ] Fall back cleanly when a language has no voice.

### Quality

- [ ] Build a small evaluation set: ~20 phrases per language covering greetings, coding requests, permission replies, and corrections.
- [ ] Test on iOS Safari/PWA, Android Chrome, and desktop Chrome/Firefox.
- [ ] Add error copy for unsupported languages, offline use, and transcription failures.

### Privacy and docs

- [ ] If cloud transcription is enabled, update the landing page, README security notes, and any privacy copy: text and code stay local, but audio is sent to the transcription provider only when the mic is used.
- [ ] Document the audio retention policy and how to disable voice entirely.

### Definition of done

A user can pick Wolof, Hausa, or Bambara, speak or type a request, review the transcript, send it, and get a reply in the same language on a phone and on desktop — with no audio retained by default.

## Release and distribution

- [x] Publish `justconnect` to npm as a single bundled package.
- [x] Deprecate the auto-created `0.0.0-stage` placeholder and `0.1.0`.
- [x] Add a GitHub Actions release workflow: build, test, publish on tag with provenance, and create release notes.
- [x] Add `CHANGELOG.md` and a versioning policy.
- [ ] Add a post-publish smoke test: `npx justconnect@latest --help` plus one live pairing run. (The `--help` half is done: the release workflow installs the exact published version and runs `--help` after publish. The live pairing run is still pending.)
- [ ] Add npm and install links to the landing footer.
- [x] Verify `npm i -g justconnect` on a clean machine for macOS, Linux, and Windows. (Weekly `smoke.yml` matrix; first dispatched run 2026-12-14 passed on all three OSes. Also verified by hand on macOS with `justconnect@0.1.2`.)

## Environments (multi-machine)

- [x] Bridge-declared environments: stable persisted id + name (`--environment-name`), carried on `bridge.hello`/hello event/snapshot/`paired`; relay groups rooms by environment. See `docs/environments.md`.
- [x] Web viewer remembers paired environments per device and switches by resuming the saved token; current environment shown in the chat sidebar.
- [ ] Simultaneous multi-environment view: keep several rooms connected at once and badge activity per environment instead of switching one at a time.

## Product and infrastructure

- [ ] Real adapters for Codex, Aider, and Gemini; today the CLI adapter only has presets.
- [ ] iOS client reusing `@justconnect/protocol` with Swift Codable types.
- [ ] Redis-backed rooms for horizontal relay scaling.
- [ ] Push notifications when an agent asks a question or finishes a long turn.
- [ ] Resume-token rotation and a per-device revocation UI.
- [ ] Richer tool rendering and diff collapsing in the web client.
- [ ] Session search across directories and archived sessions.
