import { type Database, schema } from "@ticketya/db";
import type { AdminConnector, RestApiConnectorConfig } from "@ticketya/shared";
import { and, eq, ne, sql } from "drizzle-orm";
import { ERP_PROVIDER, type SourceEnv } from "../connectors";
import { fail } from "../lib/errors";
import type { Bindings } from "../types";
import {
  getConnector,
  hasRunningSync,
  lastRunOf,
  patchErpConfig,
  SYNC_RUNNING,
  startConnectorSync,
  toAdminConnector,
} from "./connectors";

const { connector, tenantSettings } = schema;

type Env = Pick<Bindings, "INGEST_QUEUE"> & SourceEnv;

/** Whether the business has the ERP and this environment can reach it. */
export async function isErpAvailable(env: Env, db: Database, tenantId: string): Promise<boolean> {
  if (!env.ERP_CATALOG || !env.ERP_SERVICE_SECRET) return false;
  const settings = await db.query.tenantSettings.findFirst({
    where: eq(tenantSettings.tenantId, tenantId),
    columns: { erpEnabledAt: true },
  });
  return settings?.erpEnabledAt != null;
}

/** The ERP says that its catalog changed. The next cron asks what. Also while it is being connected. */
export async function noteErpChange(db: Database, tenantId: string): Promise<void> {
  await db
    .update(connector)
    .set({ config: patchErpConfig({ changedAt: Date.now() }) })
    .where(
      and(
        eq(connector.tenantId, tenantId),
        eq(connector.type, "rest_api"),
        sql`json_extract(${connector.config}, '$.provider') = ${ERP_PROVIDER}`,
      ),
    );
}

/**
 * Makes the ERP the only source of the catalog. Nothing changes until the ERP has answered with all its
 * products. From then on the previous sources are paused, and their products leave when the copy ends.
 */
export async function connectErp(env: Env, db: Database, tenantId: string): Promise<AdminConnector> {
  if (!(await isErpAvailable(env, db, tenantId))) fail(409, "Tu negocio no tiene el ERP activado.");
  const config: RestApiConnectorConfig = { provider: ERP_PROVIDER, revision: 0 };
  // The same id every time, so that two requests at once cannot create two.
  const id = `erp_${tenantId}`;
  await db
    .insert(connector)
    .values({ id, tenantId, name: "ERP", type: "rest_api", status: "paused", config: JSON.stringify(config) })
    .onConflictDoNothing();
  if (await hasRunningSync(db, tenantId, id)) fail(409, SYNC_RUNNING);

  const switchSource = () =>
    db.batch([
      db
        .update(connector)
        .set({ status: "active" })
        .where(and(eq(connector.tenantId, tenantId), eq(connector.id, id))),
      db
        .update(connector)
        .set({ status: "paused" })
        .where(and(eq(connector.tenantId, tenantId), ne(connector.id, id))),
    ]);
  await startConnectorSync(env, db, await getConnector(db, tenantId, id), "full", switchSource);
  return toAdminConnector(await getConnector(db, tenantId, id), await lastRunOf(db, tenantId, id));
}
