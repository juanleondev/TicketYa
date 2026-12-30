import { type Database, schema } from "@ticketya/db";
import { type AdminStore, type CreateStoreInput, newId, type UpdateStoreInput } from "@ticketya/shared";
import { and, asc, eq, exists, isNull, ne, notExists, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { fail, isUniqueViolation } from "../lib/errors";

const { auditLog, register, store } = schema;

const DUPLICATE_NAME = "Ya tienes una tienda activa con ese nombre.";

/**
 * Store name for lists, totals and files. A deactivated store may share its name
 * with an active one, so it is marked, as in the admin panel's filter.
 */
export const storeLabel = sql<string>`${store.name} || case when ${store.deletedAt} is null then '' else ' (desactivada)' end`;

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
  const changes = Object.fromEntries(
    Object.entries(input).filter(([key, value]) => value !== undefined && value !== before[key as keyof AdminStore]),
  ) as UpdateStoreInput;
  if (Object.keys(changes).length === 0) return before;

  const { active, ...fields } = changes;
  const conditions: SQL[] = [eq(store.tenantId, tenantId), eq(store.id, id)];
  if (active === false) {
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
  const where = and(...conditions);
  const action = active === undefined ? "update" : active ? "reactivate" : "deactivate";
  let updated: { id: string }[];
  try {
    // The audit row reads the replaced values in the same transaction, right before the UPDATE.
    [, updated] = await db.batch([
      db.insert(auditLog).select(
        db
          .select({
            id: sql<string>`${newId()}`.as("id"),
            tenantId: store.tenantId,
            userId: sql<string>`${userId}`.as("user_id"),
            registerId: sql<null>`null`.as("register_id"),
            action: sql<string>`${action}`.as("action"),
            entity: sql<string>`'store'`.as("entity"),
            entityId: sql<string>`${store.id}`.as("entity_id"),
            data: sql`json_object(
              'before', json_object('name', ${store.name}, 'address', ${store.address}, 'phone', ${store.phone}),
              'changes', json(${JSON.stringify(changes)})
            )`.as("data"),
            createdAt: sql<Date>`${now.getTime()}`.as("created_at"),
          })
          .from(store)
          .where(where),
      ),
      db
        .update(store)
        .set({ ...fields, ...(active === undefined ? {} : { deletedAt: active ? null : now }), updatedAt: now })
        .where(where)
        .returning({ id: store.id }),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) fail(409, DUPLICATE_NAME);
    throw error;
  }
  if (updated.length === 0) {
    const others = (await listStores(db, tenantId)).some((other) => other.active && other.id !== id);
    // First the rule that no change in Cajas can fix.
    if (!others) fail(409, "Es tu única tienda activa. Agrega o reactiva otra antes de desactivarla.");
    fail(409, "Esta tienda tiene cajas activas. Desactívalas primero en Cajas.");
  }
  return getStore(db, tenantId, id);
}
