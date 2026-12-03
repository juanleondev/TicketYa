import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests for pure web logic (e.g. `src/lib/pos/**`). UI is covered by Playwright (`e2e/`).
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
