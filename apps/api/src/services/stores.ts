import { type Database, schema } from "@ticketya/db";
import { type AdminStore, type CreateStoreInput, newId, type UpdateStoreInput } from "@ticketya/shared";
import { and, asc, eq, exists, isNull, ne, notExists, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { fail, isUniqueViolation } from "../lib/errors";

const { auditLog, register, store } = schema;

const DUPLICATE_NAME = "Ya tienes una tienda activa con ese nombre.";

const storeColumns = {
  id: store.id,
  name: store.name,
  address: store.address,
  phone: store.phone,
  deletedAt: store.deletedAt,
};

function toAdminStore({ deletedAt, ...row }: Omit<AdminStore, "active"> & { deletedAt: Date | null }): AdminStore {
  return { ...row, active: deletedAt === null };
}

/** Every store of the tenant, inactive ones included, by name. */
export async function listStores(db: Database, tenantId: string): Promise<AdminStore[]> {
  const rows = await db
    .select(storeColumns)
    .from(store)
    .where(eq(store.tenantId, tenantId))
    .orderBy(asc(store.name), asc(store.id));
  return rows.map(toAdminStore);
}

export async function getStore(db: Database, tenantId: string, id: string): Promise<AdminStore> {
  const [row] = await db
    .select(storeColumns)
    .from(store)
    .where(and(eq(store.tenantId, tenantId), eq(store.id, id)));
  if (!row) fail(404, "Tienda no encontrada.");
  return toAdminStore(row);
}

export async function createStore(
  db: Database,
  tenantId: string,
  userId: string,
  input: CreateStoreInput,
): Promise<AdminStore> {
  const id = newId();
  const values = { name: input.name, address: input.address ?? null, phone: input.phone ?? null };
  try {
    await db.batch([
      db.insert(store).values({ id, tenantId, ...values }),
      db
        .insert(auditLog)
        .values({ id: newId(), tenantId, userId, action: "create", entity: "store", entityId: id, data: values }),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) fail(409, DUPLICATE_NAME);
    throw error;
  }
  return getStore(db, tenantId, id);
}

/**
 * Edits, deactivates or reactivates a store. A store with active registers, or
 * the last active one, cannot be deactivated; both rules are part of the
 * UPDATE, so concurrent requests cannot get around them.
 */
export async function updateStore(
  db: Database,
  tenantId: string,
  userId: string,
  id: string,
  input: UpdateStoreInput,
): Promise<AdminStore> {
  const before = await getStore(db, tenantId, id);
  const { active, ...fields } = input;
  const deactivating = active === false && before.active;

  const conditions: (SQL | undefined)[] = [eq(store.tenantId, tenantId), eq(store.id, id)];
  if (deactivating) {
    const other = alias(store, "other_store");
    conditions.push(
      notExists(
        db
          .select({ id: register.id })
          .from(register)
          .where(and(eq(register.storeId, store.id), eq(register.active, true))),
      ),
      exists(
        db
          .select({ id: other.id })
          .from(other)
          .where(and(eq(other.tenantId, tenantId), ne(other.id, id), isNull(other.deletedAt))),
      ),
    );
  }

  const now = new Date();
  let updated: { id: string }[];
  try {
    updated = await db
      .update(store)
      .set({
        ...fields,
        ...(deactivating ? { deletedAt: now } : {}),
        ...(active === true ? { deletedAt: null } : {}),
        updatedAt: now,
      })
      .where(and(...conditions))
      .returning({ id: store.id });
  } catch (error) {
    if (isUniqueViolation(error)) fail(409, DUPLICATE_NAME);
    throw error;
  }
  if (updated.length === 0) {
    const inUse = await db.query.register.findFirst({
      where: and(eq(register.tenantId, tenantId), eq(register.storeId, id), eq(register.active, true)),
      columns: { id: true },
    });
    if (inUse) fail(409, "Esta tienda tiene cajas activas. Desactívalas primero en Cajas.");
    fail(409, "Es tu única tienda activa. Agrega o reactiva otra antes de desactivarla.");
  }

  const after = await getStore(db, tenantId, id);
  await db.insert(auditLog).values({
    id: newId(),
    tenantId,
    userId,
    action: before.active === after.active ? "update" : after.active ? "reactivate" : "deactivate",
    entity: "store",
    entityId: id,
    data: { before, after },
  });
  return after;
}
