import { Hono } from "hono";
import { inSnapshot } from "../lib/transaction";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import { idParamSchema } from "../schemas/fields";
import {
  type RegisterSaleResponse,
  type RegisterSalesResponse,
  registerSaleListQuerySchema,
} from "../schemas/register-sales";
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
  .get("/:id", validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    // At one moment: a sale that arrives meanwhile would be half shown.
    const sale = await inSnapshot(c.get("db"), (tx) => getRegisterSale(tx, c.get("tenantId"), c.get("branches"), id));
    const body: RegisterSaleResponse = { sale };
    return c.json(body);
  })
  .post("/:id/retry", requireRole("sales"), validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const body: RegisterSaleResponse = { sale: await write(c, (w) => retrySale(w, id)) };
    return c.json(body);
  });
