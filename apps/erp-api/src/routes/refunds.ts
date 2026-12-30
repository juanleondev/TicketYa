import { Hono } from "hono";
import { inSnapshot } from "../lib/transaction";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import { idParamSchema } from "../schemas/fields";
import { voidRequestSchema } from "../schemas/purchases";
import {
  type PendingRefundsResponse,
  pendingRefundQuerySchema,
  type RefundResponse,
  type RefundsResponse,
  recordRefundRequestSchema,
  refundListQuerySchema,
} from "../schemas/refunds";
import { getRefund, listPendingRefunds, listRefunds, recordRefund, voidRefund } from "../services/refunds";
import type { AppEnv } from "../types";

const idParam = validate("param", idParamSchema);
const canRead = requireRole("sales", "accountant");
/** Only the owner, as for credit notes: it is money that leaves the business. */
const canWrite = requireRole();

export const refundRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .get("/", canRead, validate("query", refundListQuerySchema), async (c) => {
    const query = c.req.valid("query");
    const body: RefundsResponse = await inSnapshot(c.get("db"), (tx) =>
      listRefunds(tx, c.get("tenantId"), c.get("branches"), query),
    );
    return c.json(body);
  })
  .get("/pending", canRead, validate("query", pendingRefundQuerySchema), async (c) => {
    const query = c.req.valid("query");
    const body: PendingRefundsResponse = await inSnapshot(c.get("db"), (tx) =>
      listPendingRefunds(tx, c.get("tenantId"), c.get("branches"), query),
    );
    return c.json(body);
  })
  .get("/:id", canRead, idParam, async (c) => {
    const { id } = c.req.valid("param");
    const body: RefundResponse = { refund: await getRefund(c.get("db"), c.get("tenantId"), c.get("branches"), id) };
    return c.json(body);
  })
  .post("/", canWrite, validate("json", recordRefundRequestSchema), async (c) => {
    const body = await write<RefundResponse>(c, (w) => recordRefund(w, c.req.valid("json")), { requireKey: true });
    return c.json(body, 201);
  })
  .post("/:id/void", canWrite, idParam, validate("json", voidRequestSchema), async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await write<RefundResponse>(c, (w) => voidRefund(w, id, c.req.valid("json"))));
  });
