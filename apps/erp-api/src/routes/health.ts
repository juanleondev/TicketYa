import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../types";

/** Monitors use `/api/health`, which never touches Postgres and so lets Neon sleep. */
export const healthRoutes = new Hono<AppEnv>().get("/", async (c) => {
  if (c.req.query("db") !== "1") return c.json({ status: "ok" as const });
  try {
    await c.get("db").execute(sql`select 1`);
  } catch (error) {
    console.error(error instanceof Error ? (error.cause ?? error) : error);
    return c.json({ error: "La base de datos no responde." }, 503);
  }
  return c.json({ status: "ok" as const, database: "ok" as const });
});
