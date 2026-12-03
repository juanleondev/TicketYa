import { type Database, schema } from "@ticketya/db";
import {
  type AdminSettings,
  type AdminStore,
  newId,
  type OnboardingInput,
  type OnboardingResponse,
  type PaymentMethodKind,
  type RestApiConnectorConfig,
  type TicketSettings,
  type UpdateSettingsInput,
} from "@ticketya/shared";
import { and, eq, isNull } from "drizzle-orm";
import { fail } from "../lib/errors";

const { connector, paymentMethod, register, store, tenantSettings } = schema;

type SettingsRow = typeof tenantSettings.$inferSelect;

/** R2 key of the tenant logo printed on tickets. */
export const logoKey = (tenantId: string) => `tenants/${tenantId}/logo`;

const DEFAULT_PAYMENT_METHODS: Array<{ name: string; kind: PaymentMethodKind; requiresReference: boolean }> = [
  { name: "Efectivo", kind: "cash", requiresReference: false },
  { name: "Yape", kind: "wallet", requiresReference: true },
  { name: "Plin", kind: "wallet", requiresReference: true },
  { name: "Tarjeta", kind: "card", requiresReference: false },
  { name: "Transferencia", kind: "transfer", requiresReference: true },
];

export function toTicketSettings(row: SettingsRow): TicketSettings {
  return {
    businessName: row.businessName,
    ruc: row.ruc,
    address: row.address,
    phone: row.phone,
    ticketWidth: row.ticketWidth,
    ticketFooter: row.ticketFooter,
    hasLogo: row.logoKey !== null,
    logoVersion: row.logoKey ? String(row.updatedAt.getTime()) : null,
  };
}

export function toAdminSettings(row: SettingsRow): AdminSettings {
  return { ...toTicketSettings(row), email: row.email };
}

export async function findSettings(db: Database, tenantId: string): Promise<SettingsRow | undefined> {
  return db.query.tenantSettings.findFirst({ where: eq(tenantSettings.tenantId, tenantId) });
}

export async function getSettings(db: Database, tenantId: string): Promise<SettingsRow> {
  const row = await findSettings(db, tenantId);
  if (!row) fail(404, "El negocio aún no está configurado.");
  return row;
}

/**
 * Creates the tenant's settings, default store, register "Caja 1" (NV01),
 * payment methods and the mock catalog connector. 409 if already onboarded.
 */
export async function onboardTenant(
  db: Database,
  tenantId: string,
  input: OnboardingInput,
): Promise<OnboardingResponse & { connector: typeof connector.$inferSelect }> {
  if (await findSettings(db, tenantId)) fail(409, "El negocio ya está configurado.");

  const storeId = newId();
  const registerId = newId();
  const connectorId = newId();
  const config: RestApiConnectorConfig = { provider: "mock", revision: 0 };
  try {
    await db.batch([
      db.insert(tenantSettings).values({
        tenantId,
        businessName: input.businessName,
        ruc: input.ruc ?? null,
        address: input.address ?? null,
        phone: input.phone ?? null,
      }),
      db.insert(store).values({ id: storeId, tenantId, name: "Tienda principal", address: input.address ?? null }),
      db.insert(register).values({ id: registerId, tenantId, storeId, name: "Caja 1", series: "NV01" }),
      ...DEFAULT_PAYMENT_METHODS.map((method, sortOrder) =>
        db.insert(paymentMethod).values({ id: newId(), tenantId, sortOrder, ...method }),
      ),
      db.insert(connector).values({
        id: connectorId,
        tenantId,
        name: "Catálogo de prueba",
        type: "rest_api",
        config: JSON.stringify(config),
      }),
    ]);
  } catch (error) {
    // Two concurrent onboarding requests: the settings primary key wins once.
    if (await findSettings(db, tenantId)) fail(409, "El negocio ya está configurado.");
    throw error;
  }

  const row = await db.query.connector.findFirst({ where: eq(connector.id, connectorId) });
  if (!row) throw new Error("Onboarding connector missing");
  return { tenantId, storeId, registerId, connectorId, connector: row };
}

export async function updateSettings(db: Database, tenantId: string, input: UpdateSettingsInput): Promise<SettingsRow> {
  await getSettings(db, tenantId);
  const changes = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
  const [row] = await db
    .update(tenantSettings)
    .set({ ...changes, updatedAt: new Date() })
    .where(eq(tenantSettings.tenantId, tenantId))
    .returning();
  if (!row) fail(404, "El negocio aún no está configurado.");
  return row;
}

export async function setLogoKey(db: Database, tenantId: string, key: string | null): Promise<SettingsRow> {
  const [row] = await db
    .update(tenantSettings)
    .set({ logoKey: key, updatedAt: new Date() })
    .where(eq(tenantSettings.tenantId, tenantId))
    .returning();
  if (!row) fail(404, "El negocio aún no está configurado.");
  return row;
}

export async function listStores(db: Database, tenantId: string): Promise<AdminStore[]> {
  return db
    .select({ id: store.id, name: store.name, address: store.address })
    .from(store)
    .where(and(eq(store.tenantId, tenantId), isNull(store.deletedAt)))
    .orderBy(store.name);
}
