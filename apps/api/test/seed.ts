import { env } from "cloudflare:workers";

/**
 * Seeds a tenant with one `sqlserver_agent` connector, or only the connector
 * when `tenantId` is an existing tenant. IDs are unique so tests never collide
 * on shared storage.
 */
export async function seedTenant(options: { agentTokenHash?: string; tenantId?: string } = {}) {
  const tenantId = options.tenantId ?? `org_${crypto.randomUUID()}`;
  const connectorId = `conn_${crypto.randomUUID()}`;
  const now = Date.now();
  await env.DB.batch([
    ...(options.tenantId
      ? []
      : [
          env.DB.prepare("INSERT INTO organization (id, name, slug, created_at) VALUES (?, ?, ?, ?)").bind(
            tenantId,
            "Ferretería Demo",
            tenantId,
            now,
          ),
        ]),
    env.DB.prepare(
      "INSERT INTO connector (id, tenant_id, name, type, agent_token_hash, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(connectorId, tenantId, "SQL Server", "sqlserver_agent", options.agentTokenHash ?? null, "active", now, now),
  ]);
  return { tenantId, connectorId };
}

/** Seeds a store, a register with series `NV01`, a seller (member of the tenant) and a cash payment method. */
export async function seedRegister(tenantId: string) {
  const ids = {
    storeId: `store_${crypto.randomUUID()}`,
    registerId: `reg_${crypto.randomUUID()}`,
    sellerId: `user_${crypto.randomUUID()}`,
    cashMethodId: `pm_${crypto.randomUUID()}`,
  };
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, 'Seller', ?, 0, ?, ?)",
    ).bind(ids.sellerId, `${ids.sellerId}@example.com`, now, now),
    env.DB.prepare(
      "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
    ).bind(`mem_${crypto.randomUUID()}`, tenantId, ids.sellerId, now),
    env.DB.prepare("INSERT INTO store (id, tenant_id, name, created_at, updated_at) VALUES (?, ?, 'Main', ?, ?)").bind(
      ids.storeId,
      tenantId,
      now,
      now,
    ),
    env.DB.prepare(
      "INSERT INTO register (id, tenant_id, store_id, name, series, created_at, updated_at) VALUES (?, ?, ?, 'Register 1', 'NV01', ?, ?)",
    ).bind(ids.registerId, tenantId, ids.storeId, now, now),
    env.DB.prepare(
      "INSERT INTO payment_method (id, tenant_id, name, kind, created_at, updated_at) VALUES (?, ?, 'Cash', 'cash', ?, ?)",
    ).bind(ids.cashMethodId, tenantId, now, now),
  ]);
  return ids;
}
