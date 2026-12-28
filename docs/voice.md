# Voice dictation (Siri-style, in the composer)

Tap the **mic** in the composer and speak your prompt instead of typing.
Live interim words appear in the text box while you talk; the pulsing red
mic + "Listening…" status show the mic is on; tap again (or send) to stop.

## Platform reality (iOS Safari / Chrome)

- Uses the Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`).
  On iOS this is backed by Apple's servers; on Android/desktop Chrome,
  Google's. **It needs internet** — offline you get a clear error, and typing
  always works.
- Feature detection: if the browser has no speech recognition, the mic
  button is not rendered at all (no dead controls).
- Language chip cycles Device → English → Français → العربية → Wolof.
  Wolof depends on device support; unsupported languages surface a specific
  error instead of failing silently. Device dictation of Wolof-quality text
  is a trigger for the server-side ASR spike already in `TODO.md`
  (Meta MMS etc.) — this phase is device dictation, honestly labeled.
- Errors are human sentences: permission denied, no speech heard, network
  needed, language unsupported. Dismiss with the ×.

## Reply language

The **Reply in** picker is separate from the dictation language: you can
dictate in French and ask for answers in Wolof. "Auto" sends no hint. "Other"
takes a BCP-47 code such as `ff` or `pt-BR`. The choice is stored per device.

The OpenCode adapter passes it as an instruction and leaves your message
untouched. On OpenCode v1 it is the message's `system` field. On v2 it is the
session instruction entry `justconnect.reply-language`, replaced or removed on
each send, so it follows whoever sent last. A send with no hint
(for example a WhatsApp message, which has no picker) removes it, and until
then it also applies to turns typed directly into that OpenCode session. That v2 endpoint is experimental;
if a server lacks it, the message is still sent and the bridge logs a warning.
The CLI adapter ignores the hint. Output quality in any language depends on
the model; Wolof, Hausa and Bambara replies have not been reviewed by native
speakers.

## Code shape

- `packages/core/src/language.ts` — picker entries, tag validation and the
  instruction text (unit-tested).

- `packages/core/src/dictation.ts` — pure segment joining/interim preview
  + language resolution (unit-tested, no browser APIs).
- `apps/web/src/useDictation.ts` — the only place that touches
  `SpeechRecognition`: lifecycle, interim vs final events, error mapping.
- `Composer.tsx` — mic button (44px, `aria-pressed`), live preview via
  `withInterim`, final segments committed via `appendFinal`.
