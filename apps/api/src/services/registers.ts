import { type Database, schema } from "@ticketya/db";
import { type AdminRegister, type CreateRegisterRequest, newId } from "@ticketya/shared";
import { and, asc, eq, exists, isNull, sql } from "drizzle-orm";
import { fail, isUniqueViolation } from "../lib/errors";
import { sha256Hex } from "../lib/hash";
import { randomToken } from "../lib/tokens";

const { auditLog, register, store } = schema;

function selectRegisters(db: Database) {
  return db
    .select({
      id: register.id,
      storeId: register.storeId,
      storeName: store.name,
      name: register.name,
      series: register.series,
      lastNumber: register.lastNumber,
      active: register.active,
      deviceTokenHash: register.deviceTokenHash,
      createdAt: register.createdAt,
    })
    .from(register)
    .innerJoin(store, eq(store.id, register.storeId));
}

type RegisterRow = Awaited<ReturnType<typeof selectRegisters>>[number];

function toAdminRegister({ deviceTokenHash, createdAt, ...row }: RegisterRow): AdminRegister {
  return { ...row, hasDevice: deviceTokenHash !== null, createdAt: createdAt.toISOString() };
}

export async function listRegisters(db: Database, tenantId: string): Promise<AdminRegister[]> {
  const rows = await selectRegisters(db)
    .where(eq(register.tenantId, tenantId))
    .orderBy(asc(store.name), asc(register.series));
  return rows.map(toAdminRegister);
}

export async function getRegister(db: Database, tenantId: string, id: string): Promise<AdminRegister> {
  const [row] = await selectRegisters(db).where(and(eq(register.tenantId, tenantId), eq(register.id, id)));
  if (!row) fail(404, "Caja no encontrada.");
  return toAdminRegister(row);
}

export async function createRegister(
  db: Database,
  tenantId: string,
  input: CreateRegisterRequest & { series: string },
): Promise<AdminRegister> {
  const found = await db.query.store.findFirst({
    where: and(eq(store.tenantId, tenantId), eq(store.id, input.storeId), isNull(store.deletedAt)),
    columns: { id: true },
  });
  if (!found) fail(404, "Tienda no encontrada.");

  const used = await db.query.register.findFirst({
    where: and(eq(register.tenantId, tenantId), eq(register.series, input.series)),
    columns: { id: true },
  });
  if (used) fail(409, `La serie ${input.series} ya está en uso.`);

  const id = newId();
  const now = new Date();
  try {
    // Selected from the store so that one deactivated meanwhile never gets an active register.
    const created = await db
      .insert(register)
      .select(
        db
          .select({
            id: sql<string>`${id}`.as("id"),
            tenantId: store.tenantId,
            storeId: store.id,
            name: sql<string>`${input.name}`.as("name"),
            series: sql<string>`${input.series}`.as("series"),
            lastNumber: sql<number>`0`.as("last_number"),
            deviceTokenHash: sql<null>`null`.as("device_token_hash"),
            active: sql<boolean>`1`.as("active"),
            createdAt: sql<Date>`${now.getTime()}`.as("created_at"),
            updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
          })
          .from(store)
          .where(and(eq(store.tenantId, tenantId), eq(store.id, input.storeId), isNull(store.deletedAt))),
      )
      .returning({ id: register.id });
    if (created.length === 0) fail(404, "Tienda no encontrada.");
  } catch (error) {
    if (isUniqueViolation(error)) fail(409, `La serie ${input.series} ya está en uso.`);
    throw error;
  }
  return getRegister(db, tenantId, id);
}

/**
 * Turns a register on or off. Its device token is kept: while the register is
 * inactive the device gets 401 and keeps its unsent notes, and it syncs them
 * as soon as the register is active again.
 */
export async function setRegisterActive(
  db: Database,
  tenantId: string,
  userId: string,
  id: string,
  active: boolean,
): Promise<AdminRegister> {
  const current = await getRegister(db, tenantId, id);
  if (current.active === active) return current;

  const now = new Date();
  const where = and(eq(register.tenantId, tenantId), eq(register.id, id), eq(register.active, !active));
  const activeStore = db
    .select({ id: store.id })
    .from(store)
    .where(and(eq(store.id, register.storeId), isNull(store.deletedAt)));
  const [updated] = await db
    .update(register)
    .set({ active, updatedAt: now })
    .where(active ? and(where, exists(activeStore)) : where)
    .returning({ id: register.id });
  const after = await getRegister(db, tenantId, id);
  if (!updated) {
    // Either a concurrent request already did it, or the store is inactive.
    if (after.active === active) return after;
    fail(409, `La tienda "${after.storeName}" está desactivada. Reactívala antes de reactivar esta caja.`);
  }
  await db.insert(auditLog).values({
    id: newId(),
    tenantId,
    userId,
    registerId: id,
    action: active ? "reactivate" : "deactivate",
    entity: "register",
    entityId: id,
  });
  return after;
}

/** Issues a new device token (returned once) and replaces any previous one. */
export async function activateRegister(
  db: Database,
  tenantId: string,
  userId: string,
  id: string,
): Promise<{ deviceToken: string; register: AdminRegister }> {
  await getRegister(db, tenantId, id);
  const deviceToken = randomToken();
  await db.batch([
    db
      .update(register)
      .set({ deviceTokenHash: await sha256Hex(deviceToken) })
      .where(and(eq(register.tenantId, tenantId), eq(register.id, id))),
    db.insert(auditLog).values({
      id: newId(),
      tenantId,
      userId,
      registerId: id,
      action: "activate_device",
      entity: "register",
      entityId: id,
    }),
  ]);
  return { deviceToken, register: await getRegister(db, tenantId, id) };
}
