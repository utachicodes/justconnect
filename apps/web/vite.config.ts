import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const src = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@justconnect/protocol": src("../../packages/protocol/src/index.ts"),
      "@justconnect/core": src("../../packages/core/src/index.ts"),
    },
  },
  server: {
    port: 5173,
  },
});
