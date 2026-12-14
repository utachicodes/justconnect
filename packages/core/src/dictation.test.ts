import { describe, expect, it } from "vitest";
import {
  appendFinal,
  joinSegments,
  messageLanguageTag,
  resolveDictationLanguage,
  withInterim,
} from "./dictation.js";

describe("joinSegments", () => {
  it("joins with a single space", () => {
    expect(joinSegments("run loop", "day")).toBe("run loop day");
  });
  it("never adds a leading space to empty text", () => {
    expect(joinSegments("", "hello")).toBe("hello");
    expect(joinSegments("   ", "hello")).toBe("hello");
  });
  it("ignores empty segments", () => {
    expect(joinSegments("hello", "")).toBe("hello");
    expect(joinSegments("hello", "  ")).toBe("hello");
    expect(joinSegments("", "")).toBe("");
  });
});

describe("appendFinal / withInterim", () => {
  it("commits finals cumulatively", () => {
    const once = appendFinal("check", "moveon");
    expect(appendFinal(once, "ci")).toBe("check moveon ci");
  });
  it("previews interim without committing it", () => {
    expect(withInterim("run tri", "age")).toBe("run tri age");
    expect(withInterim("run triage", "")).toBe("run triage");
  });
});

describe("messageLanguageTag", () => {
  it("returns the explicit tag for known ids", () => {
    expect(messageLanguageTag("fr-FR")).toBe("fr-FR");
    expect(messageLanguageTag("wo-SN")).toBe("wo-SN");
  });
  it("returns undefined for device/unknown ids (no preference)", () => {
    expect(messageLanguageTag("device")).toBeUndefined();
    expect(messageLanguageTag("nope")).toBeUndefined();
  });
});

describe("resolveDictationLanguage", () => {
  it("uses explicit tags", () => {
    expect(resolveDictationLanguage("fr-FR", "en-US")).toBe("fr-FR");
  });
  it("falls back to device language for device/unknown ids", () => {
    expect(resolveDictationLanguage("device", "wo-SN")).toBe("wo-SN");
    expect(resolveDictationLanguage("nope", "ar-SA")).toBe("ar-SA");
  });
});
