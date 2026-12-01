#!/usr/bin/env node
import { createRelay } from "./relay.js";

const argv = process.argv.slice(2);
const flag = (name: string, fallback?: string): string | undefined => {
  const index = argv.indexOf(name);
  return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
};

const port = Number(process.env.PORT ?? flag("--port", "8787"));
const host = process.env.HOST ?? flag("--host") ?? "0.0.0.0";
const adminToken = process.env.ADMIN_TOKEN ?? flag("--admin-token");
const codeTTLms = Number(process.env.PAIRING_CODE_TTL_MS ?? "900000");
const maxReplay = Number(process.env.MAX_REPLAY ?? "2000");

const config: Parameters<typeof createRelay>[0] = {
  port,
  host,
  codeTTLms,
  maxReplay,
  resumeGraceMs: 5 * 60_000,
  maxViewers: 4,
};
if (adminToken) config.adminToken = adminToken;

const relay = createRelay(config);

relay
  .listen()
  .then(() => {
    console.log(`justconnect relay listening on http://${host}:${port}`);
    console.log(`WebSocket endpoint: ws://${host}:${port}/ws`);
    console.log(`Pairing code TTL: ${Math.round(codeTTLms / 60_000)} min`);
  })
  .catch((cause) => {
    console.error("Failed to start relay:", cause);
    process.exitCode = 1;
  });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void relay.close().then(() => process.exit(0));
  });
}
