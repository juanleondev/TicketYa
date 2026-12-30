import type {
  ConnectErpResponse,
  ConnectorsResponse,
  CreateConnectorResponse,
  ProductSearchResponse,
  ResumeConnectorResponse,
  SaveSusiiConnectorResponse,
  SusiiPreviewResponse,
  SyncRunsResponse,
  TriggerSyncResponse,
} from "@ticketya/shared";
import {
  createConnectorRequestSchema,
  productSearchQuerySchema,
  saveSusiiConnectorRequestSchema,
  susiiPreviewRequestSchema,
  syncRunsQuerySchema,
} from "@ticketya/shared";
import { Hono } from "hono";
import { ProviderNotConfiguredError, SourceError } from "../../connectors";
import { fail } from "../../lib/errors";
import { validate } from "../../lib/validator";
import {
  createConnector,
  getConnector,
  hasRunningSync,
  listConnectors,
  listRuns,
  previewSusii,
  resumeAgent,
  SYNC_RUNNING,
  saveSusiiConnector,
  startConnectorSync,
} from "../../services/connectors";
import { connectErp, isErpAvailable } from "../../services/erp-catalog";
import { searchProducts } from "../../services/products";
import type { AppEnv } from "../../types";

/** Failures of the external system reach the admin with their own message. */
function failWithSource(error: unknown): never {
  if (error instanceof SourceError) fail(422, error.message);
  throw error;
}

/** Catalog connectors, their sync runs and manual syncs. */
export const adminConnectorRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const [connectors, erpAvailable] = await Promise.all([
      listConnectors(c.get("db"), c.get("tenantId")),
      isErpAvailable(c.env, c.get("db"), c.get("tenantId")),
    ]);
    const body: ConnectorsResponse = { connectors, erpAvailable };
    return c.json(body);
  })
  .post("/", validate("json", createConnectorRequestSchema), async (c) => {
    const body: CreateConnectorResponse = await createConnector(c.get("db"), c.get("tenantId"), c.req.valid("json"));
    return c.json(body, 201);
  })
  .post("/susii/preview", validate("json", susiiPreviewRequestSchema), async (c) => {
    const body: SusiiPreviewResponse = await previewSusii(
      c.env,
      c.get("db"),
      c.get("tenantId"),
      c.req.valid("json"),
    ).catch(failWithSource);
    return c.json(body);
  })
  .put("/susii", validate("json", saveSusiiConnectorRequestSchema), async (c) => {
    const connector = await saveSusiiConnector(c.env, c.get("db"), c.get("tenantId"), c.req.valid("json")).catch(
      failWithSource,
    );
    const body: SaveSusiiConnectorResponse = { connector };
    return c.json(body);
  })
  .put("/erp", async (c) => {
    const connector = await connectErp(c.env, c.get("db"), c.get("tenantId")).catch(failWithSource);
    const body: ConnectErpResponse = { connector };
    return c.json(body);
  })
  .post("/:id/sync", async (c) => {
    const db = c.get("db");
    const connector = await getConnector(db, c.get("tenantId"), c.req.param("id"));
    if (connector.type !== "rest_api") {
      fail(400, "Este conector se sincroniza desde el agente instalado en la tienda.");
    }
    if (connector.status === "paused") fail(409, "El conector está pausado.");
    if (await hasRunningSync(db, connector.tenantId, connector.id)) {
      fail(409, SYNC_RUNNING);
    }
    try {
      const body: TriggerSyncResponse = { run: await startConnectorSync(c.env, db, connector) };
      return c.json(body, 202);
    } catch (error) {
      if (error instanceof ProviderNotConfiguredError) fail(400, "El proveedor del catálogo no está configurado.");
      failWithSource(error);
    }
  })
  .post("/:id/resume", async (c) => {
    const connector = await resumeAgent(c.env, c.get("db"), c.get("tenantId"), c.req.param("id"));
    const body: ResumeConnectorResponse = { connector };
    return c.json(body);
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
