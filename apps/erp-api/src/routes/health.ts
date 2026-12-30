import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { fail } from "../lib/errors";
import { createSessionResolver } from "../lib/session";
import type { AppEnv } from "../types";

/**
 * Monitors use `/api/health`, which never touches Postgres and so lets Neon sleep. `?db=1` does,
 * so it needs a session: otherwise anyone could keep Neon awake until its monthly hours run out.
 */
export const healthRoutes = new Hono<AppEnv>().get("/", async (c) => {
  if (c.req.query("db") !== "1") return c.json({ status: "ok" as const });
  if (!(await createSessionResolver(c.env)(c.req.raw))) fail(401, "Inicia sesión para continuar.");
  try {
    await c.get("db").execute(sql`select 1`);
  } catch (error) {
    console.error(error instanceof Error ? (error.cause ?? error) : error);
    return c.json({ error: "La base de datos no responde." }, 503);
  }
  return c.json({ status: "ok" as const, database: "ok" as const });
});
