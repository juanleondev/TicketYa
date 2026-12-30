import { defineConfig } from "vitest/config";

export default defineConfig({
  // Every file creates and migrates its own database.
  test: { testTimeout: 30_000, hookTimeout: 60_000 },
});
