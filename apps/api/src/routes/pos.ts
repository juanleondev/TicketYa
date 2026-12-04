import { schema } from "@ticketya/db";
import type {
  PosBootstrapResponse,
  PosCashMovementsResponse,
  PosSaleNotesResponse,
  PosSearchResponse,
} from "@ticketya/shared";
import {
  posCashMovementsRequestSchema,
  posCatalogQuerySchema,
  posSaleNotesRequestSchema,
  posSearchQuerySchema,
} from "@ticketya/shared";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { fail } from "../lib/errors";
import { validate } from "../lib/validator";
import { requireDevice } from "../middleware/device";
import { listOpenLoans, pushCashMovements } from "../services/cash-movements";
import { pullProducts } from "../services/catalog";
import { listPaymentMethods } from "../services/payment-methods";
import { listSynonyms } from "../services/products";
import { pushSaleNotes } from "../services/sale-notes";
import { semanticSearch } from "../services/semantic";
import { listPosSellers } from "../services/team";
import { findSettings, toTicketSettings } from "../services/tenant";
import type { AppEnv } from "../types";

/** `/api/v1/pos/*`: registered devices (`Authorization: Bearer <deviceToken>`). */
export const posRoutes = new Hono<AppEnv>()
  .use(requireDevice)
  .get("/bootstrap", async (c) => {
    const db = c.get("db");
    const tenantId = c.get("tenantId");
    const [settings, store, register, paymentMethods, sellers, synonyms, openLoans] = await Promise.all([
      findSettings(db, tenantId),
      db.query.store.findFirst({
        where: and(eq(schema.store.tenantId, tenantId), eq(schema.store.id, c.get("storeId"))),
        columns: { id: true, name: true, address: true },
      }),
      db.query.register.findFirst({
        where: and(eq(schema.register.tenantId, tenantId), eq(schema.register.id, c.get("registerId"))),
        columns: { id: true, name: true, series: true, lastNumber: true },
      }),
      listPaymentMethods(db, tenantId, true),
      listPosSellers(db, tenantId),
      listSynonyms(db, tenantId),
      listOpenLoans(db, tenantId, c.get("storeId")),
    ]);
    if (!settings || !store || !register) fail(404, "El negocio aún no está configurado.");
    const body: PosBootstrapResponse = {
      settings: toTicketSettings(settings),
      store,
      register,
      paymentMethods,
      sellers,
      synonyms,
      openLoans,
    };
    return c.json(body);
  })
  .get("/catalog", validate("query", posCatalogQuerySchema), async (c) => {
    return c.json(await pullProducts(c.get("db"), c.get("tenantId"), c.req.valid("query")));
  })
  .post("/sale-notes", validate("json", posSaleNotesRequestSchema), async (c) => {
    const body: PosSaleNotesResponse = await pushSaleNotes(
      c.get("db"),
      c.get("tenantId"),
      c.req.valid("json").saleNotes,
      {
        registerId: c.get("registerId"),
        storeId: c.get("storeId"),
      },
    );
    return c.json(body);
  })
  .post("/cash-movements", validate("json", posCashMovementsRequestSchema), async (c) => {
    const body: PosCashMovementsResponse = await pushCashMovements(
      c.get("db"),
      c.get("tenantId"),
      c.req.valid("json").cashMovements,
      { registerId: c.get("registerId"), storeId: c.get("storeId") },
    );
    return c.json(body);
  })
  .get("/search", validate("query", posSearchQuerySchema), async (c) => {
    const body: PosSearchResponse = await semanticSearch(c.env, c.get("db"), c.get("tenantId"), c.req.valid("query").q);
    return c.json(body);
  });
