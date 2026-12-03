import { type Database, schema } from "@ticketya/db";
import {
  type CreatePaymentMethodRequest,
  newId,
  type PaymentMethod,
  type UpdatePaymentMethodRequest,
} from "@ticketya/shared";
import { and, asc, eq, max } from "drizzle-orm";
import { fail } from "../lib/errors";

const { paymentMethod } = schema;

const columns = {
  id: paymentMethod.id,
  name: paymentMethod.name,
  kind: paymentMethod.kind,
  requiresReference: paymentMethod.requiresReference,
  active: paymentMethod.active,
  sortOrder: paymentMethod.sortOrder,
};

/** Ordered by `sortOrder`, then name; `activeOnly` for the POS. */
export async function listPaymentMethods(db: Database, tenantId: string, activeOnly = false): Promise<PaymentMethod[]> {
  return db
    .select(columns)
    .from(paymentMethod)
    .where(and(eq(paymentMethod.tenantId, tenantId), activeOnly ? eq(paymentMethod.active, true) : undefined))
    .orderBy(asc(paymentMethod.sortOrder), asc(paymentMethod.name));
}

export async function createPaymentMethod(
  db: Database,
  tenantId: string,
  input: Required<CreatePaymentMethodRequest>,
): Promise<PaymentMethod> {
  const [last] = await db
    .select({ value: max(paymentMethod.sortOrder) })
    .from(paymentMethod)
    .where(eq(paymentMethod.tenantId, tenantId));
  const [row] = await db
    .insert(paymentMethod)
    .values({ id: newId(), tenantId, ...input, sortOrder: (last?.value ?? -1) + 1 })
    .returning(columns);
  if (!row) throw new Error("Payment method insert returned no row");
  return row;
}

export async function updatePaymentMethod(
  db: Database,
  tenantId: string,
  id: string,
  input: UpdatePaymentMethodRequest,
): Promise<PaymentMethod> {
  const changes = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
  const [row] = await db
    .update(paymentMethod)
    .set(changes)
    .where(and(eq(paymentMethod.tenantId, tenantId), eq(paymentMethod.id, id)))
    .returning(columns);
  if (!row) fail(404, "Método de pago no encontrado.");
  return row;
}
