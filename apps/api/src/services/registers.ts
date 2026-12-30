import { type Database, schema } from "@ticketya/db";
import { type AdminRegister, type CreateRegisterRequest, newId, type RequestedDocument } from "@ticketya/shared";
import { and, asc, eq, exists, isNull, lt, or, sql } from "drizzle-orm";
import { fail, isUniqueViolation } from "../lib/errors";
import { sha256Hex } from "../lib/hash";
import { randomToken } from "../lib/tokens";
import { requireErp } from "./erp-deliveries";

const { auditLog, register, saleNote, store } = schema;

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
      lastSyncAt: register.lastSyncAt,
      defaultDocument: register.defaultDocument,
      createdAt: register.createdAt,
    })
    .from(register)
    .innerJoin(store, eq(store.id, register.storeId));
}

type RegisterRow = Awaited<ReturnType<typeof selectRegisters>>[number];

function toAdminRegister({ deviceTokenHash, lastSyncAt, createdAt, ...row }: RegisterRow): AdminRegister {
  return {
    ...row,
    hasDevice: deviceTokenHash !== null,
    lastSyncAt: lastSyncAt?.toISOString() ?? null,
    createdAt: createdAt.toISOString(),
  };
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
  // Also the one that recorded sales of repeated number have, which is of no register.
  const inNotes = await db.query.saleNote.findFirst({
    where: and(eq(saleNote.tenantId, tenantId), eq(saleNote.series, input.series)),
    columns: { id: true },
  });
  if (used || inNotes) fail(409, `La serie ${input.series} ya está en uso.`);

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
            lastSyncAt: sql<null>`null`.as("last_sync_at"),
            active: sql<boolean>`1`.as("active"),
            defaultDocument: sql<null>`null`.as("default_document"),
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
 * Turns a register on or off. Its device token is kept: an inactive register
 * can still send what it recorded, but not sell (see `requireDevice`), and it
 * works again as soon as it is reactivated.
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
  const changes = active ? and(where, exists(activeStore)) : where;
  // Same transaction and condition, so the audit row exists exactly when the register changes.
  const [, updated] = await db.batch([
    db.insert(auditLog).select(
      db
        .select({
          id: sql<string>`${newId()}`.as("id"),
          tenantId: register.tenantId,
          userId: sql<string>`${userId}`.as("user_id"),
          registerId: sql<string>`${register.id}`.as("register_id"),
          action: sql<string>`${active ? "reactivate" : "deactivate"}`.as("action"),
          entity: sql<string>`'register'`.as("entity"),
          entityId: sql<string>`${register.id}`.as("entity_id"),
          data: sql<null>`null`.as("data"),
          createdAt: sql<Date>`${now.getTime()}`.as("created_at"),
        })
        .from(register)
        .where(changes),
    ),
    db.update(register).set({ active, updatedAt: now }).where(changes).returning({ id: register.id }),
  ]);
  const after = await getRegister(db, tenantId, id);
  // Nothing changed: a concurrent request already did it, or the store is inactive.
  if (updated.length === 0 && after.active !== active) {
    fail(409, `La tienda "${after.storeName}" está desactivada. Reactívala antes de reactivar esta caja.`);
  }
  return after;
}

/** What a sale starts with at this register. The seller can always choose something else. */
export async function setRegisterDefaultDocument(
  db: Database,
  tenantId: string,
  userId: string,
  id: string,
  defaultDocument: RequestedDocument | null,
): Promise<AdminRegister> {
  await requireErp(db, tenantId);
  const current = await getRegister(db, tenantId, id);
  if (current.defaultDocument === defaultDocument) return current;
  await db.batch([
    db
      .update(register)
      .set({ defaultDocument, updatedAt: new Date() })
      .where(and(eq(register.tenantId, tenantId), eq(register.id, id))),
    db.insert(auditLog).values({
      id: newId(),
      tenantId,
      userId,
      registerId: id,
      action: "set_default_document",
      entity: "register",
      entityId: id,
      data: { from: current.defaultDocument, to: defaultDocument },
    }),
  ]);
  return getRegister(db, tenantId, id);
}

const SYNC_TIME_STEP_MS = 5 * 60_000;

/** Saves when the register had sent everything. Not on every sync: there is one a minute, and D1 bills each write. */
export async function saveLastSync(db: Database, tenantId: string, id: string, now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - SYNC_TIME_STEP_MS);
  await db
    .update(register)
    .set({ lastSyncAt: now })
    .where(
      and(
        eq(register.tenantId, tenantId),
        eq(register.id, id),
        or(isNull(register.lastSyncAt), lt(register.lastSyncAt, before)),
      ),
    );
}

/** Issues a new device token (returned once) and replaces any previous one. */
export async function activateRegister(
  db: Database,
  tenantId: string,
  userId: string,
  id: string,
): Promise<{ deviceToken: string; register: AdminRegister }> {
  const { active } = await getRegister(db, tenantId, id);
  // Replacing the token here would also cut off the device that may still have notes to send.
  if (!active) fail(409, "Esta caja está desactivada. Reactívala antes de activar un dispositivo.");
  const deviceToken = randomToken();
  await db.batch([
    db
      .update(register)
      .set({ deviceTokenHash: await sha256Hex(deviceToken), lastSyncAt: null })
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
