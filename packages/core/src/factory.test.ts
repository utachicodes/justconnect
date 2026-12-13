import { describe, expect, it } from "vitest";
import {
  FACTORY_COMMANDS,
  FACTORY_SCOPES,
  buildFactoryPrompt,
  getFactoryScope,
} from "./factory.js";

describe("factory commands", () => {
  it("ships the six workspace commands", () => {
    expect(FACTORY_COMMANDS.map((c) => c.id)).toEqual([
      "loop-day",
      "triage",
      "research-sweep",
      "verify-all",
      "swarm-issues",
      "ship-check",
    ]);
  });

  it("every command has a label, description, and a scope placeholder", () => {
    for (const command of FACTORY_COMMANDS) {
      expect(command.label.length).toBeGreaterThan(0);
      expect(command.description.length).toBeGreaterThan(20);
      expect(command.template).toContain("{{scope}}");
    }
  });

  it("scopes cover all repos plus the workspace-wide option", () => {
    expect(FACTORY_SCOPES).toHaveLength(12);
    expect(FACTORY_SCOPES[0]?.id).toBe("all");
    expect(getFactoryScope("kakuzu")?.phrase).toContain("kakuzu");
    expect(getFactoryScope("nope")).toBeUndefined();
  });

  it("builds a complete prompt for a repo scope", () => {
    const prompt = buildFactoryPrompt("loop-day", "moveon");
    expect(prompt).toContain("moveon repo only");
    expect(prompt).toContain("loop-day");
    expect(prompt).not.toContain("{{scope}}");
  });

  it("loop-day is the FACTORY DAY definition, not a smaller pass", () => {
    const prompt = buildFactoryPrompt("loop-day", "all");
    expect(prompt).toContain("FACTORY DAY");
    expect(prompt).toContain("filler PRs are forbidden");
    // Repo-policy exceptions carried into the phone template.
    expect(prompt).toContain("kalangu");
    expect(prompt).toContain("T3MP3ST");
    expect(prompt).not.toContain("{{scope}}");
  });

  it("falls back to all repos for an unknown scope", () => {
    const prompt = buildFactoryPrompt("triage", "does-not-exist");
    expect(prompt).toContain("all 11 repos");
  });

  it("returns undefined for an unknown command and timeless, stable text", () => {
    expect(buildFactoryPrompt("rm-rf-everything", "all")).toBeUndefined();
    expect(buildFactoryPrompt("verify-all", "all")).toBe(buildFactoryPrompt("verify-all", "all"));
  });
});
