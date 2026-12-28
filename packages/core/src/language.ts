/**
 * Reply-language choice: pure helpers for the composer picker and for
 * adapters that turn the BCP-47 hint into an agent instruction.
 */

/** Picker entries. "auto" sends no hint; "other" takes a typed tag. */
export const REPLY_LANGUAGES: readonly { id: string; label: string; tag?: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "en-US", label: "English", tag: "en-US" },
  { id: "fr-FR", label: "Français", tag: "fr-FR" },
  { id: "wo-SN", label: "Wolof", tag: "wo-SN" },
  { id: "ha", label: "Hausa", tag: "ha" },
  { id: "bm", label: "Bambara", tag: "bm" },
  { id: "other", label: "Other" },
];

const NAMES: Record<string, string> = {
  ar: "Arabic",
  bm: "Bambara",
  en: "English",
  fr: "French",
  ha: "Hausa",
  wo: "Wolof",
};

/**
 * The trimmed tag if it is shaped like BCP-47, else undefined. The tag ends up
 * inside an agent instruction, so free text must never get through.
 */
export function normalizeLanguageTag(value: string): string | undefined {
  const tag = value.trim();
  return /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/i.test(tag) ? tag : undefined;
}

/** The hint to send for a picker choice; `other` is the typed tag. */
export function replyLanguageTag(id: string, other = ""): string | undefined {
  if (id === "other") return normalizeLanguageTag(other);
  return REPLY_LANGUAGES.find((lang) => lang.id === id)?.tag;
}

/** Instruction for the agent, or undefined when the tag is missing or malformed. */
export function replyLanguageInstruction(value: string | undefined): string | undefined {
  const tag = normalizeLanguageTag(value ?? "");
  if (!tag) return undefined;
  const name = NAMES[tag.split("-")[0]!.toLowerCase()];
  const language = name ? `${name} (BCP-47 "${tag}")` : `the language with BCP-47 tag "${tag}"`;
  return (
    `Reply in ${language} unless the user asks for a different language. ` +
    "Keep code, commands, file paths and identifiers unchanged."
  );
}
