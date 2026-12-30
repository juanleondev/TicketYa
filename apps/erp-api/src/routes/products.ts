import type { OkResponse } from "@ticketya/shared";
import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import { idParamSchema } from "../schemas/fields";
import {
  type ChangePricesResponse,
  changePricesRequestSchema,
  createProductRequestSchema,
  type ProductResponse,
  type ProductsResponse,
  productListQuerySchema,
  updateProductRequestSchema,
} from "../schemas/products";
import {
  changePrices,
  createProduct,
  deleteProduct,
  getProduct,
  listProducts,
  updateProduct,
} from "../services/products";
import type { AppEnv } from "../types";

const idParam = validate("param", idParamSchema);
const canWrite = requireRole("warehouse");
const OK: OkResponse = { ok: true };

/** Every role reads them, but only `COST_ROLES` get the cost. */
export const productRoutes = new Hono<AppEnv>()
  .get("/", validate("query", productListQuerySchema), async (c) => {
    const { roles } = c.get("session");
    const body: ProductsResponse = await listProducts(c.get("db"), c.get("tenantId"), roles, c.req.valid("query"));
    return c.json(body);
  })
  .get("/:id", idParam, async (c) => {
    const { roles } = c.get("session");
    const body: ProductResponse = {
      product: await getProduct(c.get("db"), c.get("tenantId"), roles, c.req.valid("param").id),
    };
    return c.json(body);
  })
  .post("/", canWrite, validate("json", createProductRequestSchema), async (c) => {
    const { roles } = c.get("session");
    // Nothing in a product has to be unique, so a retry without a key would add it twice.
    const body = await write<ProductResponse>(
      c,
      async (w) => ({ product: await createProduct(w, roles, c.req.valid("json")) }),
      { requireKey: true },
    );
    return c.json(body, 201);
  })
  .post("/prices", canWrite, validate("json", changePricesRequestSchema), async (c) => {
    // Without a key, a retry after a lost answer would be refused as if someone else had changed the prices.
    const body = await write<ChangePricesResponse>(c, (w) => changePrices(w, c.req.valid("json")), {
      requireKey: true,
    });
    return c.json(body);
  })
  .patch("/:id", canWrite, idParam, validate("json", updateProductRequestSchema), async (c) => {
    const { roles } = c.get("session");
    const body = await write<ProductResponse>(c, async (w) => ({
      product: await updateProduct(w, roles, c.req.valid("param").id, c.req.valid("json")),
    }));
    return c.json(body);
  })
  .delete("/:id", canWrite, idParam, async (c) => {
    return c.json(await write(c, (w) => deleteProduct(w, c.req.valid("param").id).then(() => OK)));
  });
