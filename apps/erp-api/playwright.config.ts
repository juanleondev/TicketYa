import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const databaseUrl = process.env.ERP_E2E_DATABASE_URL;
if (!databaseUrl) throw new Error("Run the e2e tests with `pnpm test:e2e`, which creates their database.");

const PORT = 8788;
/** The same Worker with the production configuration, to check what it must refuse. */
const PRODUCTION_PORT = 8798;
/** A Worker made for the tests, with what no endpoint uses yet. See e2e/sunat. */
const SUNAT_PORT = 8796;
/** TicketYa's API, where the users of the sign-in specs are. */
const TICKETYA_PORT = 8797;
const TICKETYA_STATE = ".wrangler/e2e-erp";
const SERVICE_SECRET = "e2e";
const SECRETS_KEY = randomBytes(32).toString("base64");
const ticketyaDirectory = fileURLToPath(new URL("../api", import.meta.url));

const commonEnv = {
  WRANGLER_SEND_METRICS: "false",
  // The Workers find each other here. The default folder is shared with every other `wrangler dev`.
  WRANGLER_REGISTRY_PATH: `${ticketyaDirectory}/${TICKETYA_STATE}/registry`,
};

const server = (name: string, port: number, flags: string) => ({
  name,
  // Development sessions are switched on for both: production must ignore them anyway.
  command: `pnpm exec wrangler dev --port ${port} --inspector-port ${port + 1000} --var ERP_DEV_SESSIONS:on --var ERP_SERVICE_SECRET:${SERVICE_SECRET} --var ERP_SECRETS_KEY:${SECRETS_KEY} --persist-to .wrangler/e2e-${name} ${flags}`,
  url: `http://127.0.0.1:${port}/api/health`,
  env: { CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_ERP_DB: databaseUrl, ...commonEnv },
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
    ticketyaUrl: `http://127.0.0.1:${TICKETYA_PORT}`,
    sunatUrl: `http://127.0.0.1:${SUNAT_PORT}`,
  },
  webServer: [
    {
      name: "ticketya",
      cwd: ticketyaDirectory,
      command: [
        `rm -rf ${TICKETYA_STATE}`,
        `pnpm exec wrangler d1 migrations apply DB --local --persist-to ${TICKETYA_STATE}`,
        `pnpm exec wrangler dev --port ${TICKETYA_PORT} --inspector-port ${TICKETYA_PORT + 1000} --persist-to ${TICKETYA_STATE} --var ERP_SERVICE_SECRET:${SERVICE_SECRET} --var BETTER_AUTH_SECRET:e2e-secret-at-least-32-characters-long`,
      ].join(" && "),
      url: `http://127.0.0.1:${TICKETYA_PORT}/api/health`,
      env: commonEnv,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    server("api", PORT, ""),
    server("production", PRODUCTION_PORT, "--env production"),
    server("sunat", SUNAT_PORT, "--config e2e/sunat/wrangler.jsonc"),
  ],
});
