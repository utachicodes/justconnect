import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import { defineConfig, globalIgnores } from "eslint/config";

// Lint gate for the Node packages/services (NodeNext TypeScript).
// apps/web keeps its own config (apps/web/eslint.config.js, browser/React
// globals) and is intentionally excluded here.
export default defineConfig([
  globalIgnores(["**/dist/**", "node_modules/**", "apps/**"]),
  {
    files: ["packages/**/*.{ts,tsx}", "services/**/*.{ts,tsx}"],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.node,
    },
  },
]);
