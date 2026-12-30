import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { logger } from "hono/logger";
import { createAuth } from "./lib/auth";
import { withDb } from "./middleware/db";
import { adminRoutes } from "./routes/admin";
import { companionRoutes } from "./routes/companion";
import { connectorRoutes } from "./routes/connectors";
import { erpRoutes } from "./routes/erp";
import { fileRoutes } from "./routes/files";
import { healthRoutes } from "./routes/health";
import { posRoutes } from "./routes/pos";
import type { AppEnv } from "./types";

const app = new Hono<AppEnv>()
  .basePath("/api")
  .use(logger())
  .use(withDb)
  .on(["GET", "POST"], "/auth/*", (c) => createAuth(c.env).handler(c.req.raw))
  .route("/health", healthRoutes)
  .route("/v1/connectors", connectorRoutes)
  .route("/v1/admin", adminRoutes)
  .route("/v1/pos", posRoutes)
  .route("/v1/companion", companionRoutes)
  .route("/v1/erp", erpRoutes)
  .route("/v1/files", fileRoutes);

app.notFound((c) => c.json({ error: "Recurso no encontrado." }, 404));

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ error: err.message }, err.status);
  }
  console.error(err);
  return c.json({ error: "Error interno del servidor." }, 500);
});

export { app };

/** Consumed by the web app through `hc<AppType>()` (Hono RPC). */
export type AppType = typeof app;
