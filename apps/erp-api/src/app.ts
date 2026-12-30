import { Hono } from "hono";
import { logger } from "hono/logger";
import { handleError } from "./lib/errors";
import { withDb } from "./middleware/db";
import { requireSameOrigin } from "./middleware/origin";
import { requireSession } from "./middleware/session";
import { auditLogRoutes } from "./routes/audit-log";
import { authRoutes } from "./routes/auth";
import { companyRoutes } from "./routes/company";
import { healthRoutes } from "./routes/health";
import { meRoutes } from "./routes/me";
import { userRoutes } from "./routes/users";
import type { AppEnv } from "./types";

// One line per area under `/v1`, in alphabetical order. All of them need a session.
const app = new Hono<AppEnv>()
  .basePath("/api")
  .use(logger())
  .use(withDb)
  .use(requireSameOrigin)
  .route("/auth", authRoutes)
  .route("/health", healthRoutes)
  .use("/v1/*", requireSession)
  .route("/v1/audit-log", auditLogRoutes)
  .route("/v1/company", companyRoutes)
  .route("/v1/me", meRoutes)
  .route("/v1/users", userRoutes);

app.notFound((c) => c.json({ error: "Recurso no encontrado." }, 404));
app.onError(handleError);

export { app };

/** Consumed by the web app through `hc<AppType>()` (Hono RPC). */
export type AppType = typeof app;
