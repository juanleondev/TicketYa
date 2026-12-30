import { defineConfig } from "drizzle-kit";

// Migrations are generated here and applied with `pnpm db:migrate:<environment>`.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/index.ts",
  out: "./migrations",
  // Timestamps instead of sequence numbers: two branches never create the same file name.
  migrations: { prefix: "timestamp" },
});
