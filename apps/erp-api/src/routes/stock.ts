import { Hono } from "hono";
import { validate } from "../lib/validator";
import { requireBranch } from "../middleware/branch";
import { idParamSchema } from "../schemas/fields";
import {
  type StockListResponse,
  type StockMovementsResponse,
  type StockResponse,
  stockMovementsQuerySchema,
  stockQuerySchema,
} from "../schemas/stock";
import { getStock, listMovements, listStock } from "../services/stock-reads";
import type { AppEnv } from "../types";

/** Only reads: each document moves its own stock, with `moveStock`. */
export const stockRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .get("/", validate("query", stockQuerySchema), async (c) => {
    const body: StockListResponse = await listStock(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("query"),
    );
    return c.json(body);
  })
  .get("/movements", validate("query", stockMovementsQuerySchema), async (c) => {
    const { roles } = c.get("session");
    const body: StockMovementsResponse = await listMovements(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      roles,
      c.req.valid("query"),
    );
    return c.json(body);
  })
  /** One product, by its id. */
  .get("/:id", validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const body: StockResponse = await getStock(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    return c.json(body);
  });
