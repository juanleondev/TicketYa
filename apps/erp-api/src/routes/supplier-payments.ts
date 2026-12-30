import { Hono } from "hono";
import { inSnapshot } from "../lib/transaction";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import { idParamSchema } from "../schemas/fields";
import { voidRequestSchema } from "../schemas/purchases";
import {
  recordSupplierPaymentRequestSchema,
  type SupplierPaymentResponse,
  type SupplierPaymentsResponse,
  supplierPaymentListQuerySchema,
} from "../schemas/supplier-payments";
import {
  getSupplierPayment,
  listSupplierPayments,
  recordSupplierPayment,
  voidSupplierPayment,
} from "../services/supplier-payments";
import type { AppEnv } from "../types";

const idParam = validate("param", idParamSchema);
const canRead = requireRole("warehouse", "accountant");

/** Like the purchases, never for sales: they tell what things cost. */
export const supplierPaymentRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .get("/", canRead, validate("query", supplierPaymentListQuerySchema), async (c) => {
    const body: SupplierPaymentsResponse = await listSupplierPayments(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("query"),
    );
    return c.json(body);
  })
  .get("/:id", canRead, idParam, async (c) => {
    const { id } = c.req.valid("param");
    const body: SupplierPaymentResponse = {
      payment: await inSnapshot(c.get("db"), (tx) => getSupplierPayment(tx, c.get("tenantId"), c.get("branches"), id)),
    };
    return c.json(body);
  })
  .post("/", requireRole("warehouse"), validate("json", recordSupplierPaymentRequestSchema), async (c) => {
    const body = await write<SupplierPaymentResponse>(c, (w) => recordSupplierPayment(w, c.req.valid("json")), {
      requireKey: true,
    });
    return c.json(body, 201);
  })
  // Only the owner: whoever hands over the money must not be able to say that it never went out.
  .post("/:id/void", requireRole(), idParam, validate("json", voidRequestSchema), async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await write<SupplierPaymentResponse>(c, (w) => voidSupplierPayment(w, id, c.req.valid("json"))));
  });
