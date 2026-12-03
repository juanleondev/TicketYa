import { type Database, schema } from "@ticketya/db";
import { type AdminRegister, type CreateRegisterRequest, newId } from "@ticketya/shared";
import { and, asc, eq, isNull } from "drizzle-orm";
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
  try {
    await db.insert(register).values({ id, tenantId, storeId: input.storeId, name: input.name, series: input.series });
  } catch (error) {
    if (isUniqueViolation(error)) fail(409, `La serie ${input.series} ya está en uso.`);
    throw error;
  }
  return getRegister(db, tenantId, id);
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
