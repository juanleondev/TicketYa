import type { CashMovementResponse, CashMovementsResponse, CashSummaryResponse } from "@ticketya/shared";
import { cashMovementsQuerySchema, cashSummaryQuerySchema, voidCashMovementRequestSchema } from "@ticketya/shared";
import { Hono } from "hono";
import { validate } from "../../lib/validator";
import { getCashSummary, listCashMovements, voidCashMovement } from "../../services/cash-movements";
import type { AppEnv } from "../../types";

/** Cash movements recorded by the registers, the expected cash per day, and voiding. */
export const adminCashMovementRoutes = new Hono<AppEnv>()
  .get("/", validate("query", cashMovementsQuerySchema), async (c) => {
    const body: CashMovementsResponse = await listCashMovements(c.get("db"), c.get("tenantId"), c.req.valid("query"));
    return c.json(body);
  })
  .get("/summary", validate("query", cashSummaryQuerySchema), async (c) => {
    const body: CashSummaryResponse = {
      rows: await getCashSummary(c.get("db"), c.get("tenantId"), c.req.valid("query")),
    };
    return c.json(body);
  })
  .post("/:id/void", validate("json", voidCashMovementRequestSchema), async (c) => {
    const cashMovement = await voidCashMovement(
      c.get("db"),
      c.get("tenantId"),
      c.get("userId"),
      c.req.param("id"),
      c.req.valid("json").reason,
    );
    const body: CashMovementResponse = { cashMovement };
    return c.json(body);
  });
