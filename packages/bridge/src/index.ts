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
  console.log(`justconnect bridge — expose a local coding agent to paired devices

Usage:
  justconnect [options]

Options:
  --adapter <name>   opencode (default) | codex | aider | gemini | generic | /path/to/module
  --relay <url>      Relay WebSocket URL (default ws://localhost:8787/ws)
  --code <6digits>   Reuse a specific pairing code
  --server <url>     OpenCode server URL (default http://127.0.0.1:4096)
  --password <pw>    OpenCode v2 server password (or OPENCODE_SERVER_PASSWORD)
  --dir <path>       Working directory for CLI adapters
  --command <cmd>    Override the command for the generic CLI adapter
  --name <name>      Label shown for the agent
  --help             Show this help

Config is saved to ~/.config/justconnect/bridge.json (or JUSTCONNECT_CONFIG).`);
  process.exit(0);
}

const config = loadOrCreateConfig(args);

async function makeAdapter(): Promise<Adapter> {
  const name = config.adapter;
  const cwd = config.options.dir ?? config.options.cwd;
  if (name === "opencode") {
    return new OpenCodeAdapter({
      ...(config.options.server ? { serverURL: config.options.server } : {}),
      ...(config.options.password ? { password: config.options.password } : {}),
      ...(cwd ? { directory: cwd } : {}),
    });
  }
  if (["codex", "aider", "gemini", "generic"].includes(name)) {
    return new CliAdapter({
      preset: name as "codex" | "aider" | "gemini" | "generic",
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

console.log("\n  justconnect bridge");
console.log(`  agent   ${adapter.info().name} (${adapter.platform})`);
console.log(`  relay   ${config.relay}`);
console.log(`  code    ${config.code}`);
console.log("\n  Open the web app, enter the code above, and start driving this agent.\n");

await engine.start();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void engine.stop().then(() => process.exit(0));
  });
}
