import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir, hostname } from "node:os";

import type { EnvironmentInfo } from "@justconnect/core";

export interface BridgeConfig {
  relay: string;
  code: string;
  token: string;
  adapter: string;
  options: Record<string, string>;
  /**
   * This bridge's environment identity: a stable id generated once and
   * persisted with the bridge identity, plus a display name (flag/env,
   * else the machine hostname).
   */
  environment: EnvironmentInfo;
}

export const configPath = (): string =>
  process.env.JUSTCONNECT_CONFIG || join(homedir(), ".config", "justconnect", "bridge.json");

export function parseArgs(argv: string[]): Record<string, string | boolean> {
  const result: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      result[key] = next;
      i += 1;
    } else {
      result[key] = true;
    }
  }
  return result;
}

const stringValue = (value: string | boolean | undefined): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? value : undefined;
};

export function loadOrCreateConfig(args: Record<string, string | boolean>): BridgeConfig {
  let saved: Partial<BridgeConfig> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath(), "utf8"));
    // Non-object JSON (e.g. "null") counts as unreadable — regenerate below.
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      saved = parsed as Partial<BridgeConfig>;
    }
  } catch {
    // First run or unreadable config — generate a fresh identity below.
  }

  const savedOptions =
    saved.options !== null && typeof saved.options === "object" && !Array.isArray(saved.options)
      ? saved.options
      : {};
  const optionKeys = ["server", "dir", "command", "name", "model", "cwd", "timeout", "extra-args", "password"];
  const options: Record<string, string> = { ...savedOptions };
  for (const key of optionKeys) {
    const value = stringValue(args[key]);
    if (value !== undefined) options[key] = value;
  }

  const relay =
    stringValue(args.relay) ??
    (typeof saved.relay === "string" && saved.relay.trim() ? saved.relay : undefined) ??
    (process.env.JUSTCONNECT_RELAY?.trim() || "wss://jc-relay.utachi.website/ws");
  const adapter = stringValue(args.adapter) ?? (typeof saved.adapter === "string" && saved.adapter.trim() ? saved.adapter : undefined) ?? "opencode";
  const code = stringValue(args.code) ?? (typeof saved.code === "string" && saved.code.trim() ? saved.code : undefined) ?? randomInt(0, 1_000_000).toString().padStart(6, "0");

  const savedEnvironment =
    saved.environment !== null &&
    typeof saved.environment === "object" &&
    !Array.isArray(saved.environment)
      ? (saved.environment as Partial<EnvironmentInfo>)
      : undefined;
  const environmentName =
    stringValue(args["environment-name"]) ??
    stringValue(args.environment) ??
    (typeof savedEnvironment?.name === "string" && savedEnvironment.name.trim()
      ? savedEnvironment.name.trim()
      : undefined) ??
    (process.env.JUSTCONNECT_ENVIRONMENT_NAME?.trim() || undefined) ??
    hostname().split(".")[0] ??
    "default";
  const environment: EnvironmentInfo = {
    id:
      typeof savedEnvironment?.id === "string" && savedEnvironment.id.trim()
        ? savedEnvironment.id.trim()
        : randomUUID(),
    name: environmentName,
    platform: process.platform,
  };

  const config: BridgeConfig = {
    relay,
    code,
    token: saved.token ?? randomBytes(24).toString("hex"),
    adapter,
    options,
    environment,
  };

  const path = configPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  return config;
}
