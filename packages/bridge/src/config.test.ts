import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { configPath, loadOrCreateConfig, parseArgs } from "./config.js";

const DEFAULT_RELAY = "wss://jc-relay.utachi.website/ws";
const DEFAULT_CONFIG_PATH = join(homedir(), ".config", "justconnect", "bridge.json");
const originalConfigEnv = process.env.JUSTCONNECT_CONFIG;
const originalRelayEnv = process.env.JUSTCONNECT_RELAY;

let dir: string;
let configFile: string;

const writeSaved = (content: string): void => {
  mkdirSync(dirname(configFile), { recursive: true });
  writeFileSync(configFile, content);
};

const readSaved = (): unknown => JSON.parse(readFileSync(configFile, "utf8")) as unknown;

const restoreEnv = (key: string, value: string | undefined): void => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "justconnect-bridge-config-"));
  configFile = join(dir, "nested", "bridge.json");
  process.env.JUSTCONNECT_CONFIG = configFile;
  delete process.env.JUSTCONNECT_RELAY;
});

afterEach(() => {
  restoreEnv("JUSTCONNECT_CONFIG", originalConfigEnv);
  restoreEnv("JUSTCONNECT_RELAY", originalRelayEnv);
  rmSync(dir, { recursive: true, force: true });
});

describe("parseArgs", () => {
  it("returns an empty object for empty argv", () => {
    expect(parseArgs([])).toEqual({});
  });

  it("parses space-separated --flag value pairs", () => {
    expect(parseArgs(["--relay", "wss://relay.example/ws", "--adapter", "codex", "--dir", "/work"])).toEqual({
      relay: "wss://relay.example/ws",
      adapter: "codex",
      dir: "/work",
    });
  });

  it("ignores positional and single-dash arguments", () => {
    expect(parseArgs(["start", "-h", "--adapter", "codex"])).toEqual({ adapter: "codex" });
  });

  it("marks a flag with no following value as boolean true", () => {
    expect(parseArgs(["--help"])).toEqual({ help: true });
    expect(parseArgs(["--help", "--adapter", "codex"])).toEqual({ help: true, adapter: "codex" });
  });

  it("consumes a single-dash value such as a negative number", () => {
    expect(parseArgs(["--timeout", "-5"])).toEqual({ timeout: "-5" });
  });

  it("treats a following --token as the next flag, not as a value", () => {
    expect(parseArgs(["--timeout", "--5"])).toEqual({ timeout: true, "5": true });
  });

  it("lets the last occurrence of a repeated flag win", () => {
    expect(parseArgs(["--adapter", "codex", "--adapter", "aider"])).toEqual({ adapter: "aider" });
  });

  it("consumes an empty-string value", () => {
    expect(parseArgs(["--relay", "", "--adapter", "codex"])).toEqual({ relay: "", adapter: "codex" });
  });

  it("does not split --flag=value (space-separated form only)", () => {
    expect(parseArgs(["--relay=wss://relay.example/ws", "--adapter", "codex"])).toEqual({
      "relay=wss://relay.example/ws": true,
      adapter: "codex",
    });
  });
});

describe("configPath", () => {
  it("defaults to ~/.config/justconnect/bridge.json when JUSTCONNECT_CONFIG is unset", () => {
    delete process.env.JUSTCONNECT_CONFIG;
    expect(configPath()).toBe(DEFAULT_CONFIG_PATH);
  });

  it("uses JUSTCONNECT_CONFIG when set", () => {
    process.env.JUSTCONNECT_CONFIG = "/tmp/custom/location.json";
    expect(configPath()).toBe("/tmp/custom/location.json");
  });

  it("treats an empty JUSTCONNECT_CONFIG as unset", () => {
    process.env.JUSTCONNECT_CONFIG = "";
    expect(configPath()).toBe(DEFAULT_CONFIG_PATH);
  });
});

describe("loadOrCreateConfig defaults", () => {
  it("generates a fresh identity with the default relay and adapter on first run", () => {
    const config = loadOrCreateConfig({});

    expect(config.relay).toBe(DEFAULT_RELAY);
    expect(config.adapter).toBe("opencode");
    expect(config.code).toMatch(/^\d{6}$/);
    expect(config.token).toMatch(/^[0-9a-f]{48}$/);
    expect(config.options).toEqual({});
  });

  it("creates parent directories and persists the config with mode 0o600 and a trailing newline", () => {
    const config = loadOrCreateConfig({});

    const raw = readFileSync(configFile, "utf8");
    expect(raw.endsWith("\n")).toBe(true);
    expect(JSON.parse(raw)).toEqual(config);
    expect(statSync(configFile).mode & 0o777).toBe(0o600);
  });

  it("reuses the persisted identity on the next run instead of regenerating code and token", () => {
    const first = loadOrCreateConfig({});
    const second = loadOrCreateConfig({});

    expect(second).toEqual(first);
    expect(readSaved()).toEqual(first);
  });
});

describe("loadOrCreateConfig overrides", () => {
  it("uses JUSTCONNECT_RELAY when no arg or saved relay is present", () => {
    process.env.JUSTCONNECT_RELAY = "wss://env.example/ws";

    const config = loadOrCreateConfig({});

    expect(config.relay).toBe("wss://env.example/ws");
    expect(config.adapter).toBe("opencode");
    expect(config.code).toMatch(/^\d{6}$/);
  });

  it("treats an empty JUSTCONNECT_RELAY as unset and falls back to the default relay", () => {
    process.env.JUSTCONNECT_RELAY = "";

    expect(loadOrCreateConfig({}).relay).toBe(DEFAULT_RELAY);
  });

  it("prefers args over JUSTCONNECT_RELAY and over the saved config, but keeps the saved token", () => {
    process.env.JUSTCONNECT_RELAY = "wss://env.example/ws";
    writeSaved(JSON.stringify({
      relay: "wss://saved.example/ws",
      code: "111111",
      token: "saved-token",
      adapter: "saved-adapter",
      options: { dir: "/saved", server: "http://saved.example", custom: "kept" },
      dropped: "not persisted",
    }));

    const config = loadOrCreateConfig({
      relay: "wss://arg.example/ws",
      code: "222222",
      token: "arg-token-is-ignored",
      adapter: "codex",
      dir: "/arg",
    });

    expect(config.relay).toBe("wss://arg.example/ws");
    expect(config.code).toBe("222222");
    expect(config.token).toBe("saved-token");
    expect(config.adapter).toBe("codex");
    expect(config.options).toEqual({ dir: "/arg", server: "http://saved.example", custom: "kept" });
    expect(readSaved()).toEqual(config);
    expect(config).not.toHaveProperty("dropped");
  });

  it("prefers the saved relay over JUSTCONNECT_RELAY when no arg is given", () => {
    process.env.JUSTCONNECT_RELAY = "wss://env.example/ws";
    writeSaved(JSON.stringify({
      relay: "wss://saved.example/ws",
      code: "111111",
      token: "saved-token",
      adapter: "saved-adapter",
      options: {},
    }));

    expect(loadOrCreateConfig({})).toEqual(expect.objectContaining({
      relay: "wss://saved.example/ws",
      code: "111111",
      token: "saved-token",
      adapter: "saved-adapter",
      options: {},
    }));
  });

  it("fills gaps from defaults around a partial saved config", () => {
    writeSaved(JSON.stringify({ token: "only-token" }));

    const config = loadOrCreateConfig({});

    expect(config.token).toBe("only-token");
    expect(config.relay).toBe(DEFAULT_RELAY);
    expect(config.adapter).toBe("opencode");
    expect(config.code).toMatch(/^\d{6}$/);
    expect(config.options).toEqual({});
  });

  it("maps every supported option flag into options and ignores unknown args", () => {
    const config = loadOrCreateConfig({
      server: "http://opencode.example",
      dir: "/work/project",
      command: "my-agent --flag",
      name: "My agent",
      model: "some-model",
      cwd: "/work/other",
      timeout: "30",
      "extra-args": "--extra",
      password: "secret",
      unknown: "ignored",
      help: true,
      token: "arg-token-is-ignored",
    });

    expect(config.options).toEqual({
      server: "http://opencode.example",
      dir: "/work/project",
      command: "my-agent --flag",
      name: "My agent",
      model: "some-model",
      cwd: "/work/other",
      timeout: "30",
      "extra-args": "--extra",
      password: "secret",
    });
    expect(config.token).not.toBe("arg-token-is-ignored");
    expect(config.token).toMatch(/^[0-9a-f]{48}$/);
  });

  it("option args override saved options while untouched saved options are kept", () => {
    writeSaved(JSON.stringify({
      options: { dir: "/saved", cwd: "/saved-cwd", server: "http://saved.example" },
    }));

    const config = loadOrCreateConfig({ dir: "/arg" });

    expect(config.options).toEqual({ dir: "/arg", cwd: "/saved-cwd", server: "http://saved.example" });
  });

  it("ignores boolean args for string fields in favour of saved values", () => {
    writeSaved(JSON.stringify({
      relay: "wss://saved.example/ws",
      code: "111111",
      token: "saved-token",
      adapter: "saved-adapter",
      options: { dir: "/saved" },
    }));

    const config = loadOrCreateConfig({ relay: true, code: true, adapter: true, dir: true });

    expect(config).toEqual(expect.objectContaining({
      relay: "wss://saved.example/ws",
      code: "111111",
      token: "saved-token",
      adapter: "saved-adapter",
      options: { dir: "/saved" },
    }));
  });

  it("ignores boolean args for string fields in favour of defaults when nothing is saved", () => {
    const config = loadOrCreateConfig({ relay: true, code: true, adapter: true, dir: true });

    expect(config.relay).toBe(DEFAULT_RELAY);
    expect(config.adapter).toBe("opencode");
    expect(config.code).toMatch(/^\d{6}$/);
    expect(config.options).toEqual({});
  });

  it("applies parsed CLI flags end to end via parseArgs", () => {
    const config = loadOrCreateConfig(parseArgs([
      "--relay", "wss://cli.example/ws",
      "--adapter", "codex",
      "--dir", "/work/project",
      "--code", "654321",
    ]));

    expect(config.relay).toBe("wss://cli.example/ws");
    expect(config.adapter).toBe("codex");
    expect(config.code).toBe("654321");
    expect(config.options).toEqual({ dir: "/work/project" });
  });
});

describe("loadOrCreateConfig invalid and corrupt input", () => {
  it("regenerates a fresh identity when the saved file is not valid JSON", () => {
    writeSaved("{not json");

    const config = loadOrCreateConfig({});

    expect(config.relay).toBe(DEFAULT_RELAY);
    expect(config.adapter).toBe("opencode");
    expect(config.code).toMatch(/^\d{6}$/);
    expect(config.token).toMatch(/^[0-9a-f]{48}$/);
    expect(config.options).toEqual({});
  });

  it("regenerates a fresh identity when the saved file is empty", () => {
    writeSaved("");

    const config = loadOrCreateConfig({});

    expect(config.relay).toBe(DEFAULT_RELAY);
    expect(config.adapter).toBe("opencode");
    expect(config.code).toMatch(/^\d{6}$/);
  });

  it("regenerates a fresh identity when the saved JSON is null", () => {
    writeSaved("null");

    const config = loadOrCreateConfig({});

    expect(config.relay).toBe(DEFAULT_RELAY);
    expect(config.adapter).toBe("opencode");
    expect(config.code).toMatch(/^\d{6}$/);
    expect(config.token).toMatch(/^[0-9a-f]{48}$/);
    expect(config.options).toEqual({});
  });

  it("regenerates a fresh identity when the saved JSON root is not an object", () => {
    for (const content of ["[]", JSON.stringify("hi"), "42"]) {
      writeSaved(content);

      const config = loadOrCreateConfig({});

      expect(config.relay).toBe(DEFAULT_RELAY);
      expect(config.adapter).toBe("opencode");
      expect(config.code).toMatch(/^\d{6}$/);
      expect(config.options).toEqual({});
    }
  });

  it("drops a non-object saved options value but keeps other saved fields", () => {
    for (const options of ["ab", 42]) {
      writeSaved(JSON.stringify({ relay: "wss://saved.example/ws", options }));

      const config = loadOrCreateConfig({});

      expect(config.relay).toBe("wss://saved.example/ws");
      expect(config.options).toEqual({});
    }
  });

  it("passes through non-empty invalid values as-is (no deep validation)", () => {
    const config = loadOrCreateConfig({
      relay: "not-a-url",
      code: "abc",
      adapter: "custom",
      timeout: "notanumber",
    });

    expect(config.relay).toBe("not-a-url");
    expect(config.code).toBe("abc");
    expect(config.adapter).toBe("custom");
    expect(config.options).toEqual({ timeout: "notanumber" });
    expect(readSaved()).toEqual(config);
  });

  it("treats empty-string CLI args as unset (consistent with env), so fallbacks win", () => {
    process.env.JUSTCONNECT_RELAY = "wss://env.example/ws";
    writeSaved(JSON.stringify({ relay: "wss://saved.example/ws", code: "111111", adapter: "saved-adapter" }));

    const config = loadOrCreateConfig({ relay: "", code: "", adapter: "  " });

    expect(config.relay).toBe("wss://saved.example/ws");
    expect(config.code).toBe("111111");
    expect(config.adapter).toBe("saved-adapter");
  });

  it("propagates the write error when the config path is a directory", () => {
    process.env.JUSTCONNECT_CONFIG = dir;

    expect(() => loadOrCreateConfig({})).toThrow(/EISDIR/);
  });
});

describe("environment identity", () => {
  it("generates a stable id and a hostname-derived name on first run, persisted after", () => {
    const first = loadOrCreateConfig({});
    expect(first.environment.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.environment.name.length).toBeGreaterThan(0);
    expect(typeof first.environment.platform).toBe("string");
    const second = loadOrCreateConfig({});
    expect(second.environment).toEqual(first.environment);
  });

  it("honors --environment-name and keeps the saved id", () => {
    const first = loadOrCreateConfig({ "environment-name": "Build Server" });
    expect(first.environment.name).toBe("Build Server");
    const renamed = loadOrCreateConfig({ "environment-name": "CI Box" });
    expect(renamed.environment.id).toBe(first.environment.id);
    expect(renamed.environment.name).toBe("CI Box");
  });

  it("falls back to JUSTCONNECT_ENVIRONMENT_NAME without a flag", () => {
    const original = process.env.JUSTCONNECT_ENVIRONMENT_NAME;
    process.env.JUSTCONNECT_ENVIRONMENT_NAME = "Env Box";
    try {
      expect(loadOrCreateConfig({}).environment.name).toBe("Env Box");
    } finally {
      restoreEnv("JUSTCONNECT_ENVIRONMENT_NAME", original);
    }
  });

  it("keeps a saved environment id and name verbatim", () => {
    writeSaved(JSON.stringify({
      relay: DEFAULT_RELAY,
      environment: { id: "env-saved", name: "Tower", platform: "linux" },
    }));
    const loaded = loadOrCreateConfig({});
    expect(loaded.environment).toEqual({ id: "env-saved", name: "Tower", platform: process.platform });
  });
});
