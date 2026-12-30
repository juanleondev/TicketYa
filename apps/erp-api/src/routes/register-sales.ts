import { Hono } from "hono";
import { trySendSoon } from "../lib/send-queue";
import { inSnapshot } from "../lib/transaction";
import { validate } from "../lib/validator";
import { announceSales, write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import { idParamSchema } from "../schemas/fields";
import {
  invoiceRegisterSaleRequestSchema,
  type RegisterSaleDifferencesResponse,
  type RegisterSaleResponse,
  type RegisterSalesResponse,
  registerSaleDifferencesQuerySchema,
  registerSaleListQuerySchema,
} from "../schemas/register-sales";
import { findDifferences } from "../services/register-sale-differences";
import { invoiceSale, issueRequestedDocuments } from "../services/register-sale-documents";
import { getRegisterSale, listRegisterSales } from "../services/register-sale-reads";
import { retrySale } from "../services/register-sales";
import type { AppEnv } from "../types";

export const registerSaleRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .get("/", validate("query", registerSaleListQuerySchema), async (c) => {
    const body: RegisterSalesResponse = await listRegisterSales(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("query"),
    );
    return c.json(body);
  })
  .get("/differences", validate("query", registerSaleDifferencesQuerySchema), async (c) => {
    const body: RegisterSaleDifferencesResponse = await findDifferences(
      c.get("db"),
      c.env,
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("query"),
    );
    return c.json(body);
  })
  .get("/:id", validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    // At one moment: a sale that arrives meanwhile would be half shown.
    const sale = await inSnapshot(c.get("db"), (tx) => getRegisterSale(tx, c.get("tenantId"), c.get("branches"), id));
    const body: RegisterSaleResponse = { sale };
    return c.json(body);
  })
  .post("/:id/retry", requireRole("sales"), validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const [db, tenantId] = [c.get("db"), c.get("tenantId")];
    const { saleNoteId } = await write(c, (w) => retrySale(w, id));
    // Its own transaction: what stops the document never stops the stock.
    await trySendSoon(c.env, await issueRequestedDocuments(db, { tenantId, saleNoteIds: [saleNoteId] }));
    announceSales(c);
    const body: RegisterSaleResponse = { sale: await getRegisterSale(db, tenantId, c.get("branches"), id) };
    return c.json(body);
  })
  .post(
    "/:id/document",
    requireRole("sales"),
    validate("param", idParamSchema),
    validate("json", invoiceRegisterSaleRequestSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const { sale, documentId } = await write(c, (w) => invoiceSale(w, id, c.req.valid("json")), { requireKey: true });
      await trySendSoon(c.env, [{ tenantId: c.get("tenantId"), documentId }]);
      const body: RegisterSaleResponse = { sale };
      return c.json(body, 201);
    },
  );
