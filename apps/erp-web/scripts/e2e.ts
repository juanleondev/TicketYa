import { spawn } from "node:child_process";
import { createTestDatabase } from "@ticketya/erp-db/testing";

// `pnpm test:e2e [playwright arguments]`: a new database for this run, dropped at the end.
const database = await createTestDatabase();
try {
  const child = spawn("playwright", ["test", ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, ERP_E2E_DATABASE_URL: database.url },
  });
  // Wait for Playwright to stop its servers, then drop the database. It only does so on SIGINT.
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill("SIGINT"));
  process.exitCode = await new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
} finally {
  await database.drop();
}
