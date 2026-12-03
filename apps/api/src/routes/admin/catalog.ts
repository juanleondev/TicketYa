import type {
  ConnectorsResponse,
  CreateConnectorResponse,
  ProductSearchResponse,
  SyncRunsResponse,
  TriggerSyncResponse,
} from "@ticketya/shared";
import { createConnectorRequestSchema, productSearchQuerySchema, syncRunsQuerySchema } from "@ticketya/shared";
import { Hono } from "hono";
import { ProviderNotConfiguredError } from "../../connectors";
import { fail } from "../../lib/errors";
import { validate } from "../../lib/validator";
import {
  createConnector,
  getConnector,
  hasRunningSync,
  listConnectors,
  listRuns,
  startConnectorSync,
} from "../../services/connectors";
import { searchProducts } from "../../services/products";
import type { AppEnv } from "../../types";

/** Catalog connectors, their sync runs and manual syncs. */
export const adminConnectorRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const body: ConnectorsResponse = { connectors: await listConnectors(c.get("db"), c.get("tenantId")) };
    return c.json(body);
  })
  .post("/", validate("json", createConnectorRequestSchema), async (c) => {
    const body: CreateConnectorResponse = await createConnector(c.get("db"), c.get("tenantId"), c.req.valid("json"));
    return c.json(body, 201);
  })
  .post("/:id/sync", async (c) => {
    const db = c.get("db");
    const connector = await getConnector(db, c.get("tenantId"), c.req.param("id"));
    if (connector.type !== "rest_api") {
      fail(400, "Este conector se sincroniza desde el agente instalado en la tienda.");
    }
    if (connector.status === "paused") fail(409, "El conector está pausado.");
    if (await hasRunningSync(db, connector.tenantId, connector.id)) {
      fail(409, "Ya hay una sincronización en curso. Espera a que termine.");
    }
    try {
      const body: TriggerSyncResponse = { run: await startConnectorSync(c.env, db, connector) };
      return c.json(body, 202);
    } catch (error) {
      if (error instanceof ProviderNotConfiguredError) fail(400, "El proveedor del catálogo no está configurado.");
      throw error;
    }
  })
  .get("/:id/runs", validate("query", syncRunsQuerySchema), async (c) => {
    const db = c.get("db");
    const tenantId = c.get("tenantId");
    const connector = await getConnector(db, tenantId, c.req.param("id"));
    const body: SyncRunsResponse = { runs: await listRuns(db, tenantId, connector.id, c.req.valid("query").limit) };
    return c.json(body);
  });

export const adminProductRoutes = new Hono<AppEnv>().get(
  "/",
  validate("query", productSearchQuerySchema),
  async (c) => {
    const body: ProductSearchResponse = await searchProducts(
      c.env,
      c.get("db"),
      c.get("tenantId"),
      c.req.valid("query"),
    );
    return c.json(body);
  },
);
