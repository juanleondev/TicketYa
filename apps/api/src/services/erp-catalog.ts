import { type Database, schema } from "@ticketya/db";
import type { AdminConnector, RestApiConnectorConfig } from "@ticketya/shared";
import { and, eq, exists, isNull, ne, sql } from "drizzle-orm";
import { ERP_PROVIDER, ProviderNotConfiguredError, type SourceEnv } from "../connectors";
import { fail } from "../lib/errors";
import type { Bindings } from "../types";
import {
  findErpConnector,
  getConnector,
  hasRunningSync,
  lastRunOf,
  patchErpConfig,
  removeProducts,
  SYNC_RUNNING,
  startConnectorSync,
  toAdminConnector,
} from "./connectors";

const { connector, product, tenantSettings } = schema;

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
 * Makes the ERP the only source of the catalog. The previous one keeps working until the ERP has
 * answered with all its products. Safe to repeat: it finishes whatever was left half done.
 */
export async function connectErp(env: Env, db: Database, tenantId: string): Promise<AdminConnector> {
  if (!(await isErpAvailable(env, db, tenantId))) fail(409, "Tu negocio no tiene el ERP activado.");
  // Its pending batches would bring back the products of a source that was just retired.
  const all = await db.select({ id: connector.id }).from(connector).where(eq(connector.tenantId, tenantId));
  const running = await Promise.all(all.map(({ id }) => hasRunningSync(db, tenantId, id)));
  if (running.includes(true)) fail(409, SYNC_RUNNING);

  const config: RestApiConnectorConfig = { provider: ERP_PROVIDER, revision: 0 };
  // The same id every time, so that two requests at once cannot create two.
  const id = `erp_${tenantId}`;
  await db
    .insert(connector)
    .values({ id, tenantId, name: "ERP", type: "rest_api", status: "paused", config: JSON.stringify(config) })
    .onConflictDoNothing();
  const row = await findErpConnector(db, tenantId);
  if (!row) throw new Error("ERP connector not saved");

  await startConnectorSync(env, db, row).catch((error) => {
    if (error instanceof ProviderNotConfiguredError) fail(409, "Tu negocio no tiene el ERP activado.");
    throw error;
  });
  const others = and(eq(connector.tenantId, tenantId), ne(connector.id, row.id));
  await db.batch([
    db
      .update(connector)
      .set({ status: "active" })
      .where(and(eq(connector.tenantId, tenantId), eq(connector.id, row.id))),
    db.update(connector).set({ status: "paused" }).where(others),
  ]);
  const withProducts = await db
    .select({ id: connector.id })
    .from(connector)
    .where(
      and(
        others,
        exists(
          db
            .select({ id: product.id })
            .from(product)
            .where(
              and(eq(product.tenantId, tenantId), eq(product.connectorId, connector.id), isNull(product.deletedAt)),
            ),
        ),
      ),
    );
  for (const source of withProducts) await removeProducts(env, tenantId, source.id);

  return toAdminConnector(await getConnector(db, tenantId, row.id), await lastRunOf(db, tenantId, row.id));
}
