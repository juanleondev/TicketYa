import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { logger } from "hono/logger";
import { createAuth } from "./lib/auth";
import { withDb } from "./middleware/db";
import { connectorRoutes } from "./routes/connectors";
import { healthRoutes } from "./routes/health";
import { syncRoutes } from "./routes/sync";
import type { AppEnv } from "./types";

const app = new Hono<AppEnv>()
  .basePath("/api")
  .use(logger())
  .use(withDb)
  .on(["GET", "POST"], "/auth/*", (c) => createAuth(c.env).handler(c.req.raw))
  .route("/health", healthRoutes)
  .route("/v1/sync", syncRoutes)
  .route("/v1/connectors", connectorRoutes);

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ error: err.message }, err.status);
  }
  console.error(err);
  return c.json({ error: "Internal server error" }, 500);
});

export { app };

/** Consumed by the web app through `hc<AppType>()` (Hono RPC). */
export type AppType = typeof app;
