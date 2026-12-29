import { createMiddleware } from "hono/factory";
import { openDb } from "../lib/db";
import type { AppEnv } from "../types";

export const withDb = createMiddleware<AppEnv>(async (c, next) => {
  const { db, close } = openDb(c.env);
  c.set("db", db);
  try {
    await next();
  } finally {
    c.executionCtx.waitUntil(close());
  }
});
