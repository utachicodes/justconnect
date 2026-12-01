import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { discoverOpenCodeServer, resolveServers } from "./service.js";

function fakeHome(files: Record<string, unknown>): string {
  const home = mkdtempSync(join(tmpdir(), "jc-opencode-"));
  for (const [name, value] of Object.entries(files)) {
    const path = join(home, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, JSON.stringify(value));
  }
  return home;
}

const env = {} as NodeJS.ProcessEnv;

describe("OpenCode service discovery", () => {
  it("reads the running service URL and password", () => {
    const home = fakeHome({
      ".local/state/opencode/service.json": {
        url: "http://127.0.0.1:49374",
        password: "secret",
        pid: 1,
      },
    });
    expect(discoverOpenCodeServer(env, home)).toEqual({
      url: "http://127.0.0.1:49374",
      password: "secret",
      source: "service.json",
    });
  });

  it("falls back to the persisted password on the default port", () => {
    const home = fakeHome({
      ".config/opencode/service.json": { password: "secret" },
    });
    expect(discoverOpenCodeServer(env, home)).toEqual({
      url: "http://127.0.0.1:4096",
      password: "secret",
      source: "service.json",
    });
  });

  it("honours XDG directories", () => {
    const home = fakeHome({
      "state/opencode/service.json": { url: "http://127.0.0.1:5000", password: "p" },
    });
    const xdg = { XDG_STATE_HOME: join(home, "state") } as NodeJS.ProcessEnv;
    expect(discoverOpenCodeServer(xdg, home)?.url).toBe("http://127.0.0.1:5000");
  });

  it("returns nothing when OpenCode has never run", () => {
    expect(discoverOpenCodeServer(env, fakeHome({}))).toBeUndefined();
  });

  it("tries an explicit URL first, then discovery, then the default port", () => {
    const home = fakeHome({
      ".local/state/opencode/service.json": { url: "http://127.0.0.1:49374", password: "discovered" },
    });
    const servers = resolveServers({ serverURL: "http://example.test:1" }, env, home);
    expect(servers.map((server) => server.url)).toEqual([
      "http://example.test:1",
      "http://127.0.0.1:49374",
      "http://127.0.0.1:4096",
    ]);
    expect(servers[0]?.password).toBeUndefined();
    expect(servers[1]?.password).toBe("discovered");
  });

  it("does not leak a discovered password to an explicit remote URL", () => {
    const home = fakeHome({
      ".local/state/opencode/service.json": { url: "http://127.0.0.1:49374", password: "discovered" },
    });
    const servers = resolveServers({ serverURL: "http://example.test:1" }, env, home);
    expect(servers[0]?.password).toBeUndefined();
  });

  it("prefers an explicit password", () => {
    const home = fakeHome({
      ".local/state/opencode/service.json": { url: "http://127.0.0.1:49374", password: "discovered" },
    });
    const servers = resolveServers({ password: "given" }, env, home);
    expect(servers.every((server) => server.password === "given")).toBe(true);
  });
});
