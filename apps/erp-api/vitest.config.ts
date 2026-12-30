import { defineConfig } from "vitest/config";

// These run in Node, straight against Postgres. The Playwright specs cover the Workers runtime.
export default defineConfig({
  test: { include: ["test/**/*.test.ts"], globalSetup: ["./test/global-setup.ts"], testTimeout: 30_000 },
});
