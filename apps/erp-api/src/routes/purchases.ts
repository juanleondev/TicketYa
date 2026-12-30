import type { OkResponse } from "@ticketya/shared";
import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import { idParamSchema } from "../schemas/fields";
import {
  type PurchaseResponse,
  type PurchasesResponse,
  purchaseListQuerySchema,
  type SavePurchaseResponse,
  savePurchaseRequestSchema,
  updatePurchaseRequestSchema,
  type VoidPurchaseResponse,
  voidRequestSchema,
} from "../schemas/purchases";
import { deletePurchase, getPurchase, listPurchases, savePurchase, voidPurchase } from "../services/purchases";
import type { AppEnv } from "../types";

const idParam = validate("param", idParamSchema);
const canRead = requireRole("warehouse", "accountant");
const canWrite = requireRole("warehouse");
const OK: OkResponse = { ok: true };

/** Sales never gets in: every answer has costs. */
export const purchaseRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .get("/", canRead, validate("query", purchaseListQuerySchema), async (c) => {
    const body: PurchasesResponse = await listPurchases(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("query"),
    );
    return c.json(body);
  })
  .get("/:id", canRead, idParam, async (c) => {
    const body: PurchaseResponse = {
      purchase: await getPurchase(c.get("db"), c.get("tenantId"), c.get("branches"), c.req.valid("param").id),
    };
    return c.json(body);
  })
  .post("/", canWrite, validate("json", savePurchaseRequestSchema), async (c) => {
    const body = await write<SavePurchaseResponse>(c, (w) => savePurchase(w, c.req.valid("json")), {
      requireKey: true,
    });
    return c.json(body, 201);
  })
  .put("/:id", canWrite, idParam, validate("json", updatePurchaseRequestSchema), async (c) => {
    const { id } = c.req.valid("param");
    const { updatedAt, ...input } = c.req.valid("json");
    return c.json(await write<SavePurchaseResponse>(c, (w) => savePurchase(w, input, { id, updatedAt })));
  })
  .delete("/:id", canWrite, idParam, async (c) => {
    return c.json(await write(c, (w) => deletePurchase(w, c.req.valid("param").id).then(() => OK)));
  })
  .post("/:id/void", canWrite, idParam, validate("json", voidRequestSchema), async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await write<VoidPurchaseResponse>(c, (w) => voidPurchase(w, id, c.req.valid("json"))));
  });
