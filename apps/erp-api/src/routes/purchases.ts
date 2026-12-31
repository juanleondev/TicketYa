import type { OkResponse } from "@ticketya/shared";
import { Hono } from "hono";
import { inSnapshot } from "../lib/transaction";
import { validate } from "../lib/validator";
import { type Write, write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import { idParamSchema } from "../schemas/fields";
import {
  type ProductPurchasesResponse,
  type PurchaseResponse,
  type PurchasesResponse,
  productPurchasesQuerySchema,
  purchaseListQuerySchema,
  type SavePurchaseResponse,
  savePurchaseRequestSchema,
  supplierCreditNoteParamSchema,
  supplierCreditNoteRequestSchema,
  supplierRefundParamSchema,
  supplierRefundRequestSchema,
  updatePurchaseRequestSchema,
  type VoidPurchaseResponse,
  voidRequestSchema,
} from "../schemas/purchases";
import {
  deletePurchase,
  getPurchase,
  listProductPurchases,
  listPurchases,
  savePurchase,
  voidPurchase,
} from "../services/purchases";
import { registerSupplierCreditNote, voidSupplierCreditNote } from "../services/supplier-credit-notes";
import { recordSupplierRefund, voidSupplierRefund } from "../services/supplier-refunds";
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
  .get("/lines", canRead, validate("query", productPurchasesQuerySchema), async (c) => {
    const body: ProductPurchasesResponse = await listProductPurchases(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("query"),
    );
    return c.json(body);
  })
  .get("/:id", canRead, idParam, async (c) => {
    const { id } = c.req.valid("param");
    const body: PurchaseResponse = {
      purchase: await inSnapshot(c.get("db"), (tx) => getPurchase(tx, c.get("tenantId"), c.get("branches"), id)),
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
  })
  .post("/:id/credit-notes", canWrite, idParam, validate("json", supplierCreditNoteRequestSchema), async (c) => {
    const { id } = c.req.valid("param");
    const run = async (w: Write) => {
      const { shortages } = await registerSupplierCreditNote(w, id, c.req.valid("json"));
      return { purchase: await getPurchase(w.tx, w.tenantId, w.branches, id), shortages };
    };
    return c.json(await write<VoidPurchaseResponse>(c, run, { requireKey: true }), 201);
  })
  .post(
    "/:id/credit-notes/:noteId/void",
    canWrite,
    validate("param", supplierCreditNoteParamSchema),
    validate("json", voidRequestSchema),
    async (c) => {
      const { id, noteId } = c.req.valid("param");
      const run = async (w: Write) => {
        const { shortages } = await voidSupplierCreditNote(w, id, noteId, c.req.valid("json"));
        return { purchase: await getPurchase(w.tx, w.tenantId, w.branches, id), shortages };
      };
      return c.json(await write<VoidPurchaseResponse>(c, run));
    },
  )
  .post("/:id/refunds", canWrite, idParam, validate("json", supplierRefundRequestSchema), async (c) => {
    const { id } = c.req.valid("param");
    const run = async (w: Write) => {
      await recordSupplierRefund(w, id, c.req.valid("json"));
      return { purchase: await getPurchase(w.tx, w.tenantId, w.branches, id) };
    };
    return c.json(await write<PurchaseResponse>(c, run, { requireKey: true }), 201);
  })
  // Only the owner: whoever received the money must not be able to say that it never came.
  .post(
    "/:id/refunds/:refundId/void",
    requireRole(),
    validate("param", supplierRefundParamSchema),
    validate("json", voidRequestSchema),
    async (c) => {
      const { id, refundId } = c.req.valid("param");
      const run = async (w: Write) => {
        await voidSupplierRefund(w, id, refundId, c.req.valid("json"));
        return { purchase: await getPurchase(w.tx, w.tenantId, w.branches, id) };
      };
      return c.json(await write<PurchaseResponse>(c, run));
    },
  );
