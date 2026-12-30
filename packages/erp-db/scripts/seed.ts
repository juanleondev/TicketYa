import { Pool } from "pg";
import { createDb } from "../src";
import { databaseUrl } from "../src/environments";
import { seed } from "../src/seed";

// Local only: `databaseUrl("local")` rejects any other host.
const pool = new Pool({ connectionString: databaseUrl("local") });
try {
  await seed(createDb(pool));
  console.log("Seeded the local database.");
} finally {
  await pool.end();
}
