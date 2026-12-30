import { createMiddleware } from "hono/factory";
import { fail } from "../lib/errors";
import type { AppEnv } from "../types";

/**
 * For every area whose data is kept per branch. It refuses people without a branch, and turns into an
 * error any answer that never checked one. A test fails if a route neither has it nor is listed there
 * as shared by the whole company.
 */
export const requireBranch = createMiddleware<AppEnv>(async (c, next) => {
  const branches = c.get("branches");
  if (branches.scope.read.length === 0) {
    fail(403, "Todavía no tienes una sucursal asignada. Pídesela al dueño del negocio.");
  }
  branches.require();
  await next();
  if (c.res.ok) branches.assertChecked();
});
