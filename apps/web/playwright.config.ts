import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const PORT = 3000;
// `E2E_TARGET=prod` runs the suite against the OpenNext production build in workerd
// (service worker registered, OpenNext request handling) instead of `next dev`.
const PROD = process.env.E2E_TARGET === "prod";
const API_PORT = 8787;
const SUSII_PORT = 8799;
// E2E runs get their own local D1/R2/KV/Queue state so they never touch `pnpm dev` data.
const API_PERSIST_DIR = ".wrangler/e2e";

// `wrangler dev` needs BETTER_AUTH_SECRET: create the gitignored `.dev.vars` from the example
// with a throwaway secret when it is missing (fresh clones and CI).
const devVars = fileURLToPath(new URL("../api/.dev.vars", import.meta.url));
if (!existsSync(devVars)) {
  const example = readFileSync(`${devVars}.example`, "utf8");
  const secret = randomBytes(32).toString("base64");
  writeFileSync(devVars, example.replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${secret}`));
}

// The web app reaches the API through the `API` service binding, resolved via wrangler's dev
// registry. The default registry is machine-wide, so any other `ticketya-api` dev session or
// Workers test run (e.g. another checkout) can take over the name; a private one avoids that.
const REGISTRY_DIR = `${API_PERSIST_DIR}/registry`;
const serverEnv = {
  WRANGLER_REGISTRY_PATH: fileURLToPath(new URL(`../api/${REGISTRY_DIR}`, import.meta.url)),
  WRANGLER_SEND_METRICS: "false",
};

export default defineConfig({
  testDir: "./e2e",
  // `*.prod.spec.ts` needs the production build (e.g. offline navigation via the service worker).
  testIgnore: PROD ? [] : ["**/*.prod.spec.ts"],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  // The full MVP flow (sign-up, catalog sync, POS sale, export) is long, and `next dev`
  // compiles every route on its first visit.
  timeout: 180_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "on-first-retry",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    // Sellers mostly use tablets at the counter.
    { name: "tablet", use: { ...devices["Galaxy Tab S9"] } },
  ],
  webServer: [
    {
      // Stand-in for the Susii API (live search).
      name: "susii",
      cwd: "../api",
      command: "node scripts/fake-susii.mjs",
      port: SUSII_PORT,
      env: { PORT: String(SUSII_PORT) },
      reuseExistingServer: !process.env.CI,
    },
    {
      // The API Worker on Miniflare, after applying the D1 migrations to the e2e state.
      name: "api",
      cwd: "../api",
      command: [
        // Servers killed by a previous run leave their registry entries behind, and wrangler
        // refuses to replace an entry for several minutes, so start from an empty registry.
        `rm -rf ${REGISTRY_DIR}`,
        `pnpm exec wrangler d1 migrations apply DB --local --persist-to ${API_PERSIST_DIR}`,
        `pnpm exec wrangler dev --port ${API_PORT} --persist-to ${API_PERSIST_DIR} --var SUSII_API_URL:http://localhost:${SUSII_PORT}`,
      ].join(" && "),
      url: `http://localhost:${API_PORT}/api/health`,
      env: serverEnv,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      name: "web",
      command: PROD
        ? `pnpm exec opennextjs-cloudflare build && pnpm exec opennextjs-cloudflare preview --port ${PORT}`
        : "pnpm dev",
      url: `http://localhost:${PORT}`,
      env: serverEnv,
      reuseExistingServer: !process.env.CI,
      timeout: PROD ? 300_000 : 120_000,
    },
  ],
});
