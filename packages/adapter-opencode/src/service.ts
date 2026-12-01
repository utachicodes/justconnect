import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface DiscoveredServer {
  url: string;
  password?: string;
  /** Where the coordinates came from, for log lines. */
  source: string;
}

export interface ServerCandidate extends DiscoveredServer {}

const readJSON = (path: string): Record<string, unknown> | undefined => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
};

const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/** OpenCode keeps its service coordinates under the XDG state dir. */
export function servicePaths(env: NodeJS.ProcessEnv = process.env, home = homedir()) {
  const stateBase = str(env.XDG_STATE_HOME) ?? join(home, ".local", "state");
  const configBase = str(env.XDG_CONFIG_HOME) ?? join(home, ".config");
  return {
    state: join(stateBase, "opencode", "service.json"),
    config: join(configBase, "opencode", "service.json"),
  };
}

/**
 * OpenCode v2 runs a background service and records its URL and password in
 * `service.json`, so the adapter can attach without any flags. Older builds
 * only persist the password; those still listen on the default port.
 */
export function discoverOpenCodeServer(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): DiscoveredServer | undefined {
  const paths = servicePaths(env, home);
  const state = readJSON(paths.state);
  const config = readJSON(paths.config);
  const password = str(state?.password) ?? str(config?.password);
  const url = str(state?.url);
  if (url) return { url: url.replace(/\/+$/, ""), ...(password ? { password } : {}), source: "service.json" };
  if (password) {
    return { url: "http://127.0.0.1:4096", password, source: "service.json" };
  }
  return undefined;
}

/**
 * Ordered list of servers to try: an explicit flag/env wins, then whatever
 * OpenCode is running, then the default port. Duplicates are dropped.
 */
export function resolveServers(
  options: { serverURL?: string; password?: string } = {},
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): ServerCandidate[] {
  const discovered = discoverOpenCodeServer(env, home);
  const explicitURL = options.serverURL ?? str(env.OPENCODE_SERVER);
  const explicitPassword = options.password ?? str(env.OPENCODE_SERVER_PASSWORD);
  const candidates: ServerCandidate[] = [];
  const push = (url: string, source: string, password?: string) => {
    const normalized = url.replace(/\/+$/, "");
    if (candidates.some((candidate) => candidate.url === normalized)) return;
    candidates.push({ url: normalized, ...(password ? { password } : {}), source });
  };
  if (explicitURL) push(explicitURL, "flag", explicitPassword);
  if (discovered) push(discovered.url, discovered.source, explicitPassword ?? discovered.password);
  push("http://127.0.0.1:4096", "default port", explicitPassword ?? discovered?.password);
  return candidates;
}
