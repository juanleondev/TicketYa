import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const databaseUrl = process.env.ERP_E2E_DATABASE_URL;
if (!databaseUrl) throw new Error("Run the e2e tests with `pnpm test:e2e`, which creates their database.");

const PORT = 3001;
const API_PORT = 8788;
const API_DIR = "../erp-api";
const PERSIST_DIR = ".wrangler/e2e-web";
const REGISTRY_DIR = `${PERSIST_DIR}/registry`;
/** TicketYa's API, where the people of a business are. */
const TICKETYA_PORT = 8797;
const TICKETYA_DIR = "../api";
const TICKETYA_STATE = ".wrangler/e2e-erp-web";
const SERVICE_SECRET = "e2e";
const SECRETS_KEY = randomBytes(32).toString("base64");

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
  metadata: { ticketyaUrl: `http://127.0.0.1:${TICKETYA_PORT}` },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "tablet", use: { ...devices["Galaxy Tab S9"] } },
  ],
  webServer: [
    {
      name: "ticketya",
      cwd: TICKETYA_DIR,
      command: [
        // The first server to start also clears the registry: a dead one of the last run would answer.
        `rm -rf ${TICKETYA_STATE} ${API_DIR}/${REGISTRY_DIR}`,
        `pnpm exec wrangler d1 migrations apply DB --local --persist-to ${TICKETYA_STATE}`,
        `pnpm exec wrangler dev --port ${TICKETYA_PORT} --inspector-port ${TICKETYA_PORT + 1000} --persist-to ${TICKETYA_STATE} --var ERP_SERVICE_SECRET:${SERVICE_SECRET} --var BETTER_AUTH_SECRET:e2e-secret-at-least-32-characters-long`,
      ].join(" && "),
      url: `http://127.0.0.1:${TICKETYA_PORT}/api/health`,
      env,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      name: "api",
      cwd: API_DIR,
      command: `pnpm exec wrangler dev --port ${API_PORT} --inspector-port 9230 --var ERP_DEV_SESSIONS:on --var ERP_SERVICE_SECRET:${SERVICE_SECRET} --var ERP_SECRETS_KEY:${SECRETS_KEY} --persist-to ${PERSIST_DIR}`,
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      env,
      // Never a server that is already running: it would use another database.
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      // For the specs that sign in for real. Its address is in the configuration of both APIs. Built,
      // because its `next dev` sometimes gets stuck reloading the login page and every spec fails.
      name: "ticketya-web",
      cwd: "../web",
      command: "pnpm exec opennextjs-cloudflare build && pnpm exec opennextjs-cloudflare preview --port 3000",
      url: "http://localhost:3000/icon.svg",
      env,
      reuseExistingServer: false,
      timeout: 300_000,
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
