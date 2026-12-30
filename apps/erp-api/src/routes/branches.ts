import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import {
  type BranchesResponse,
  type BranchResponse,
  createBranchRequestSchema,
  updateBranchRequestSchema,
} from "../schemas/branches";
import { idParamSchema, listQuerySchema } from "../schemas/fields";
import { createBranch, getBranch, listBranches, updateBranch } from "../services/branches";
import type { AppEnv } from "../types";

export const branchRoutes = new Hono<AppEnv>()
  .get("/", validate("query", listQuerySchema), async (c) => {
    const includeInactive = c.req.valid("query").includeInactive === "true";
    const body: BranchesResponse = { branches: await listBranches(c.get("db"), c.get("tenantId"), includeInactive) };
    return c.json(body);
  })
  .get("/:id", validate("param", idParamSchema), async (c) => {
    const body: BranchResponse = {
      branch: await getBranch(c.get("db"), c.get("tenantId"), c.req.valid("param").id),
    };
    return c.json(body);
  })
  .post("/", requireRole("owner"), validate("json", createBranchRequestSchema), async (c) => {
    const body = await write<BranchResponse>(c, async (w) => ({ branch: await createBranch(w, c.req.valid("json")) }));
    return c.json(body, 201);
  })
  .patch(
    "/:id",
    requireRole("owner"),
    validate("param", idParamSchema),
    validate("json", updateBranchRequestSchema),
    async (c) => {
      const body = await write<BranchResponse>(c, async (w) => ({
        branch: await updateBranch(w, c.req.valid("param").id, c.req.valid("json")),
      }));
      return c.json(body);
    },
  );
