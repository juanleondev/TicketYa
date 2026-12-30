import { defineConfig } from "@playwright/test";

const databaseUrl = process.env.ERP_E2E_DATABASE_URL;
if (!databaseUrl) throw new Error("Run the e2e tests with `pnpm test:e2e`, which creates their database.");

const PORT = 8788;
/** The same Worker with the production configuration, to check what it must refuse. */
const PRODUCTION_PORT = 8798;
/** A Worker made for the tests, with what no endpoint uses yet. See e2e/sunat. */
const SUNAT_PORT = 8799;

const server = (name: string, port: number, flags: string) => ({
  name,
  // Development sessions are switched on for both: production must ignore them anyway.
  command: `pnpm exec wrangler dev --port ${port} --inspector-port ${port + 1000} --var ERP_DEV_SESSIONS:on --persist-to .wrangler/e2e-${name} ${flags}`,
  url: `http://127.0.0.1:${port}/api/health`,
  env: { CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_ERP_DB: databaseUrl, WRANGLER_SEND_METRICS: "false" },
  // Never a server that is already running: it would use another database.
  reuseExistingServer: false,
  timeout: 120_000,
});

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: { baseURL: `http://127.0.0.1:${PORT}` },
  metadata: {
    productionUrl: `http://127.0.0.1:${PRODUCTION_PORT}`,
    sunatUrl: `http://127.0.0.1:${SUNAT_PORT}`,
  },
  webServer: [
    server("api", PORT, ""),
    server("production", PRODUCTION_PORT, "--env production"),
    server("sunat", SUNAT_PORT, "--config e2e/sunat/wrangler.jsonc"),
  ],
});
