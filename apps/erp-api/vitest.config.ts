import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// These run in Node, straight against Postgres. The Playwright specs cover the Workers runtime.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    alias: { "cloudflare:workers": fileURLToPath(new URL("./test/cloudflare-workers.ts", import.meta.url)) },
    globalSetup: ["./test/global-setup.ts"],
    testTimeout: 30_000,
  },
});
