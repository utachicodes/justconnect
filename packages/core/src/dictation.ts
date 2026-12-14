/**
 * Dictation text assembly: pure helpers that merge speech-recognition
 * segments into composer text. No I/O, timers, or browser APIs here
 * (house rule for @justconnect/core) — the web hook owns the
 * SpeechRecognition lifecycle and feeds us plain strings.
 */

/** Join two text segments with exactly one space when both are non-empty. */
export function joinSegments(left: string, right: string): string {
  const l = left.trimEnd();
  const r = right.trim();
  if (!l) return r;
  if (!r) return l;
  return `${l} ${r}`;
}

/** Append a finalized recognition segment to committed composer text. */
export function appendFinal(committed: string, finalText: string): string {
  return joinSegments(committed, finalText);
}

/**
 * Preview committed text plus the current interim (unfinalized) segment.
 * The interim segment is display-only: it is replaced wholesale as the
 * recognizer refines it, and only `appendFinal` output is ever committed.
 */
export function withInterim(committed: string, interim: string): string {
  return joinSegments(committed, interim);
}

/** Dictation languages offered in the UI. First entry = follow device. */
export const DICTATION_LANGUAGES: readonly { id: string; label: string; tag?: string }[] = [
  { id: "device", label: "Device" },
  { id: "en-US", label: "English", tag: "en-US" },
  { id: "fr-FR", label: "Français", tag: "fr-FR" },
  { id: "ar-SA", label: "العربية", tag: "ar-SA" },
  { id: "wo-SN", label: "Wolof", tag: "wo-SN" },
];

/** Resolve the BCP-47 tag to use, falling back to the device language. */
export function resolveDictationLanguage(id: string, deviceLanguage: string): string {
  const found = DICTATION_LANGUAGES.find((lang) => lang.id === id);
  return found?.tag ?? deviceLanguage ?? "en-US";
}

/**
 * Reply-language hint to send with a message for a dictation-language id:
 * the explicit tag, or undefined for "device"/unknown ids (no preference —
 * the agent follows the message itself). Pure, like the rest of this file.
 */
export function messageLanguageTag(id: string): string | undefined {
  return DICTATION_LANGUAGES.find((lang) => lang.id === id)?.tag;
}
