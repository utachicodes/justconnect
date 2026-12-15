#!/usr/bin/env node
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Adapter } from "@justconnect/core";
import OpenCodeAdapter from "@justconnect/adapter-opencode";
import { CliAdapter } from "@justconnect/adapter-cli";
import { loadOrCreateConfig, parseArgs } from "./config.js";
import { BridgeEngine } from "./engine.js";

const args = parseArgs(process.argv.slice(2));

if (args.help || args.h) {
  console.log(`justconnect — reach your local coding agent from any device

Usage:
  justconnect

That is it. The bridge finds your running OpenCode, dials the public relay,
and prints a code to type at https://justconnect.utachi.website.

Options:
  --relay <url>      Relay WebSocket URL (or JUSTCONNECT_RELAY)
  --adapter <name>   opencode (default) | codex | claude | aider | gemini | generic | /path/to/module
  --dir <path>       Project directory the agent works in (default: current directory)
  --code <6digits>   Reuse a specific pairing code
  --server <url>     OpenCode server URL (auto-detected by default)
  --password <pw>    OpenCode password (auto-detected by default)
  --command <cmd>    Command for the generic CLI adapter
  --name <name>      Label shown for the agent
  --environment-name <name>  Display name for this machine/environment (default: hostname)
  --help             Show this help

Config is saved to ~/.config/justconnect/bridge.json (or JUSTCONNECT_CONFIG).`);
  process.exit(0);
}

const config = loadOrCreateConfig(args);

function webURL(relay: string): string {
  if (process.env.JUSTCONNECT_WEB) return process.env.JUSTCONNECT_WEB;
  return /(^|\.)utachi\.website/.test(relay) ? "https://justconnect.utachi.website" : "http://localhost:5173";
}

async function makeAdapter(): Promise<Adapter> {
  const name = config.adapter;
  const cwd = config.options.dir ?? config.options.cwd;
  if (name === "opencode") {
    return new OpenCodeAdapter({
      ...(config.options.server ? { serverURL: config.options.server } : {}),
      ...(config.options.password ? { password: config.options.password } : {}),
      // Scope to the project the bridge was started in, like `opencode` does.
      directory: cwd ?? process.cwd(),
    });
  }
  if (["codex", "claude", "aider", "gemini", "generic"].includes(name)) {
    return new CliAdapter({
      preset: name as "codex" | "claude" | "aider" | "gemini" | "generic",
      ...(cwd ? { cwd } : {}),
      ...(config.options.command ? { command: config.options.command } : {}),
    });
  }
  // Custom adapter module: export default a class implementing Adapter.
  const modulePath = pathToFileURL(resolve(name)).href;
  const loaded = (await import(modulePath)) as { default?: new (options: Record<string, string>) => Adapter };
  if (!loaded.default) throw new Error(`Custom adapter ${name} has no default export.`);
  return new loaded.default(config.options);
}

const adapter = await makeAdapter();
const engine = new BridgeEngine({ config, adapter });

console.log("");
console.log(`  justconnect  ·  ${adapter.info().name}  ·  code ${config.code}`);
console.log("");
console.log(`  Open ${webURL(config.relay)} and enter the code above.`);
console.log("  Leave this running. Codes refresh automatically. Ctrl-C to stop.");
console.log("");

try {
  await engine.start();
} catch (cause) {
  console.error(`\n  ${cause instanceof Error ? cause.message : String(cause)}\n`);
  process.exit(1);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void engine.stop().then(() => process.exit(0));
  });
}
