import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const databaseUrl = process.env.ERP_E2E_DATABASE_URL;
if (!databaseUrl) throw new Error("Run the e2e tests with `pnpm test:e2e`, which creates their database.");

const PORT = 3001;
const API_PORT = 8788;
const API_DIR = "../erp-api";
const PERSIST_DIR = ".wrangler/e2e-web";
/** TicketYa, for the specs of the sign-in: its API and its web app, on their usual ports. */
const TICKETYA_API_PORT = 8787;
const TICKETYA_PORT = 3000;
const SERVICE_SECRET = "e2e";
const REGISTRY_DIR = `${PERSIST_DIR}/registry`;

const env = {
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_ERP_DB: databaseUrl,
  WRANGLER_SEND_METRICS: "false",
  // The web app finds the API through wrangler's registry of dev servers, which is shared by the
  // whole machine. A private one never connects to the API of another checkout.
  WRANGLER_REGISTRY_PATH: fileURLToPath(new URL(`${API_DIR}/${REGISTRY_DIR}`, import.meta.url)),
};

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  // `next dev` compiles every route on its first visit.
  timeout: 90_000,
  expect: { timeout: 20_000 },
  use: { baseURL: `http://localhost:${PORT}` },
  metadata: { ticketyaApiUrl: `http://127.0.0.1:${TICKETYA_API_PORT}` },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "tablet", use: { ...devices["Galaxy Tab S9"] } },
  ],
  webServer: [
    {
      name: "api",
      cwd: API_DIR,
      command: `rm -rf ${REGISTRY_DIR} && pnpm exec wrangler dev --port ${API_PORT} --inspector-port 9230 --var ERP_DEV_SESSIONS:on --var ERP_SERVICE_SECRET:${SERVICE_SECRET} --persist-to ${PERSIST_DIR}`,
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      env,
      // Never a server that is already running: it would use another database.
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      name: "ticketya-api",
      cwd: "../api",
      command: [
        `rm -rf ${PERSIST_DIR}`,
        `pnpm exec wrangler d1 migrations apply DB --local --persist-to ${PERSIST_DIR}`,
        `pnpm exec wrangler dev --port ${TICKETYA_API_PORT} --inspector-port 9231 --persist-to ${PERSIST_DIR} --var ERP_SERVICE_SECRET:${SERVICE_SECRET} --var BETTER_AUTH_SECRET:e2e-secret-at-least-32-characters-long`,
      ].join(" && "),
      url: `http://127.0.0.1:${TICKETYA_API_PORT}/api/health`,
      env,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      name: "ticketya-web",
      cwd: "../web",
      command: "pnpm dev",
      url: `http://localhost:${TICKETYA_PORT}/icon.svg`,
      env,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      name: "web",
      command: "pnpm dev",
      url: `http://localhost:${PORT}/icon.svg`,
      env,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
