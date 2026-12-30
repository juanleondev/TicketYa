import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests of pure logic. The screens are covered by Playwright (`e2e/`).
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
