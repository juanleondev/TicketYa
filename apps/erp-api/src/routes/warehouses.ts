import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import { branchListQuerySchema, idParamSchema } from "../schemas/fields";
import {
  createWarehouseRequestSchema,
  updateWarehouseRequestSchema,
  type WarehouseResponse,
  type WarehousesResponse,
} from "../schemas/warehouses";
import { createWarehouse, listWarehouses, updateWarehouse } from "../services/warehouses";
import type { AppEnv } from "../types";

export const warehouseRoutes = new Hono<AppEnv>()
  .get("/", validate("query", branchListQuerySchema), async (c) => {
    const body: WarehousesResponse = {
      warehouses: await listWarehouses(c.get("db"), c.get("tenantId"), c.req.valid("query")),
    };
    return c.json(body);
  })
  .post("/", requireRole("owner"), validate("json", createWarehouseRequestSchema), async (c) => {
    const body = await write<WarehouseResponse>(c, async (w) => ({
      warehouse: await createWarehouse(w, c.req.valid("json")),
    }));
    return c.json(body, 201);
  })
  .patch(
    "/:id",
    requireRole("owner"),
    validate("param", idParamSchema),
    validate("json", updateWarehouseRequestSchema),
    async (c) => {
      const body = await write<WarehouseResponse>(c, async (w) => ({
        warehouse: await updateWarehouse(w, c.req.valid("param").id, c.req.valid("json")),
      }));
      return c.json(body);
    },
  );
