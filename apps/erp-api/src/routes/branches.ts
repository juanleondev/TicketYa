import { type Context, Hono } from "hono";
import { openDb } from "../lib/db";
import { describeError, fail } from "../lib/errors";
import { trySendSoon } from "../lib/send-queue";
import { ticketya } from "../lib/ticketya";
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
import { issueRequestedDocuments } from "../services/register-sale-documents";
import { reportSales } from "../services/register-sale-reports";
import { settleWaitingSales } from "../services/register-sales";
import type { AppEnv } from "../types";

/** The database cannot check this one: the stores are TicketYa's. They are never deleted there. */
async function assertStore(c: Context<AppEnv>, storeId: string | null | undefined) {
  if (!storeId) return;
  const stores = await ticketya(c.env).listStores(c.get("tenantId"));
  if (!stores.some(({ id }) => id === storeId)) fail(404, "Esa tienda no está en tu TicketYa.");
}

/** The sales that waited for this store, after the answer. If it fails, the scheduled run finds them. */
function settleSales(c: Context<AppEnv>, storeId: string | null | undefined): void {
  if (!storeId) return;
  const tenantId = c.get("tenantId");
  const run = async () => {
    // The database of the request closes with it.
    const { db, close } = openDb(c.env);
    try {
      // One that cannot take its stock does not stop the documents of the others.
      await settleWaitingSales(db, tenantId).finally(async () =>
        trySendSoon(c.env, await issueRequestedDocuments(db, { tenantId })),
      );
    } catch (error) {
      console.error(`Sales were left for the scheduled run: ${describeError(error)}`);
    } finally {
      await reportSales(db, c.env, tenantId);
      await close();
    }
  };
  c.executionCtx.waitUntil(run());
}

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
    await assertStore(c, c.req.valid("json").storeId);
    const body = await write<BranchResponse>(c, async (w) => ({ branch: await createBranch(w, c.req.valid("json")) }));
    settleSales(c, body.branch.storeId);
    return c.json(body, 201);
  })
  .patch(
    "/:id",
    requireRole("owner"),
    validate("param", idParamSchema),
    validate("json", updateBranchRequestSchema),
    async (c) => {
      await assertStore(c, c.req.valid("json").storeId);
      const body = await write<BranchResponse>(c, async (w) => ({
        branch: await updateBranch(w, c.req.valid("param").id, c.req.valid("json")),
      }));
      settleSales(c, c.req.valid("json").storeId);
      return c.json(body);
    },
  );
