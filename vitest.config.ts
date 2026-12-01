import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (pkg: string) => fileURLToPath(new URL(pkg, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@justconnect/protocol": src("./packages/protocol/src/index.ts"),
      "@justconnect/core": src("./packages/core/src/index.ts"),
      "@justconnect/bridge": src("./packages/bridge/src/index.ts"),
      "@justconnect/adapter-opencode": src("./packages/adapter-opencode/src/index.ts"),
      "@justconnect/adapter-cli": src("./packages/adapter-cli/src/index.ts"),
    },
  },
  test: {
    include: ["packages/**/*.test.ts", "services/**/*.test.ts"],
    environment: "node",
    testTimeout: 15_000,
  },
});
