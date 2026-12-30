import { type Database, schema } from "@ticketya/db";
import {
  type DecideErpDeliveriesRequest,
  type ErpDeliveriesQuery,
  type ErpDeliveriesResponse,
  type ErpDeliverySummary,
  type ErpDeliveryView,
  newId,
} from "@ticketya/shared";
import { and, asc, count, desc, eq, exists, gte, inArray, isNotNull, isNull, or, type SQL, sql } from "drizzle-orm";
import { fail } from "../lib/errors";
import { filterOnly } from "../lib/sql";
import { ISSUED, undelivered, VOIDED } from "./erp-delivery";
import { storeLabel } from "./stores";

const { auditLog, domainEvent, saleNote, store, tenantSettings } = schema;

const DAY_MS = 24 * 3_600_000;
const NO_LONGER_PENDING = "Estas ventas ya cambiaron. Actualiza la lista.";

async function findEnabledAt(db: Database, tenantId: string): Promise<Date | null> {
  const settings = await db.query.tenantSettings.findFirst({
    where: eq(tenantSettings.tenantId, tenantId),
    columns: { erpEnabledAt: true },
  });
  return settings?.erpEnabledAt ?? null;
}

async function requireErp(db: Database, tenantId: string): Promise<Date> {
  return (await findEnabledAt(db, tenantId)) ?? fail(409, "Este negocio no tiene el ERP.");
}

const isPending = and(undelivered, isNotNull(domainEvent.nextDeliveryAt));

/** Needs a join with `sale_note`. What was received before the ERP was enabled is history, not a decision. */
function viewCondition(tenantId: string, view: ErpDeliveryView, enabledAt: Date): SQL | undefined {
  const ofTenant = and(eq(domainEvent.tenantId, tenantId), inArray(domainEvent.type, [ISSUED, VOIDED]));
  if (view === "pending") return and(ofTenant, isPending);
  if (view === "review") return and(ofTenant, eq(domainEvent.deliveryHold, "review"));
  return and(
    ofTenant,
    eq(domainEvent.deliveryHold, "skipped"),
    // Also true of the sales below; it keeps the history out of what is read.
    gte(domainEvent.createdAt, enabledAt),
    or(eq(domainEvent.type, VOIDED), gte(saleNote.receivedAt, enabledAt)),
  );
}

export async function getDeliverySummary(db: Database, tenantId: string): Promise<ErpDeliverySummary> {
  if (!(await findEnabledAt(db, tenantId))) return { enabled: false, pending: 0, review: 0, attention: 0 };
  const ofTenant = and(eq(domainEvent.tenantId, tenantId), inArray(domainEvent.type, [ISSUED, VOIDED]));
  const [[pending], [review]] = await Promise.all([
    db
      .select({
        total: count(),
        late: sql<number>`coalesce(sum(${domainEvent.deliveryError} is not null or ${domainEvent.createdAt} < ${Date.now() - DAY_MS}), 0)`,
      })
      .from(domainEvent)
      .where(and(ofTenant, isPending)),
    db
      .select({ total: count() })
      .from(domainEvent)
      .where(and(ofTenant, eq(domainEvent.deliveryHold, "review"))),
  ]);
  const inReview = review?.total ?? 0;
  return {
    enabled: true,
    pending: pending?.total ?? 0,
    review: inReview,
    attention: inReview + Number(pending?.late ?? 0),
  };
}

export async function listDeliveries(
  db: Database,
  tenantId: string,
  query: ErpDeliveriesQuery,
): Promise<ErpDeliveriesResponse> {
  const enabledAt = await requireErp(db, tenantId);
  const where = viewCondition(tenantId, query.view, enabledAt);
  const direction = query.view === "skipped" ? desc : asc;
  const [rows, [total]] = await Promise.all([
    db
      .select({
        event: domainEvent,
        series: saleNote.series,
        number: saleNote.number,
        total: saleNote.total,
        status: saleNote.status,
        issuedAt: saleNote.issuedAt,
        receivedAt: saleNote.receivedAt,
        storeName: storeLabel,
      })
      .from(domainEvent)
      .innerJoin(saleNote, eq(saleNote.id, domainEvent.aggregateId))
      .innerJoin(store, eq(store.id, saleNote.storeId))
      .where(where)
      .orderBy(direction(domainEvent.createdAt), direction(domainEvent.id))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize),
    db
      .select({ value: count() })
      .from(domainEvent)
      .innerJoin(saleNote, eq(saleNote.id, domainEvent.aggregateId))
      .where(where),
  ]);
  return {
    page: query.page,
    pageSize: query.pageSize,
    total: total?.value ?? 0,
    deliveries: rows.map(({ event, status, issuedAt, receivedAt, ...sale }) => ({
      ...sale,
      id: event.id,
      kind: event.type === VOIDED ? "void" : "sale",
      saleNoteId: event.aggregateId,
      saleNoteStatus: status,
      issuedAt: issuedAt.toISOString(),
      receivedAt: receivedAt.toISOString(),
      createdAt: event.createdAt.toISOString(),
      attempts: event.deliveryAttempts,
      publishedAt: event.publishedAt?.toISOString() ?? null,
      nextAttemptAt: event.nextDeliveryAt?.toISOString() ?? null,
      error: event.deliveryError,
      canSend: event.type === ISSUED && event.deliveryHold !== null,
    })),
  };
}

/** 404 when an id is not an event of the tenant that goes to the ERP. */
async function requireEvents(db: Database, tenantId: string, ids: string[]): Promise<void> {
  const [found] = await db
    .select({ value: count() })
    .from(domainEvent)
    .where(
      and(
        filterOnly(domainEvent.tenantId, tenantId),
        inArray(domainEvent.id, ids),
        inArray(domainEvent.type, [ISSUED, VOIDED]),
      ),
    );
  if (found?.value !== ids.length) fail(404, "Venta no encontrada.");
}

/** One audit row per event that `where` matches, for the batch that makes the change. */
function audit(db: Database, userId: string, action: string, ids: string[], where: SQL | undefined) {
  return ids.map((id) =>
    db.insert(auditLog).select(
      db
        .select({
          id: sql<string>`${newId()}`.as("id"),
          tenantId: domainEvent.tenantId,
          userId: sql<string>`${userId}`.as("user_id"),
          registerId: sql<null>`null`.as("register_id"),
          action: sql<string>`${action}`.as("action"),
          entity: sql<string>`'sale_note'`.as("entity"),
          entityId: sql<string>`${domainEvent.aggregateId}`.as("entity_id"),
          data: sql`json_object('eventId', ${domainEvent.id}, 'type', ${domainEvent.type}, 'hold', ${domainEvent.deliveryHold}, 'error', ${domainEvent.deliveryError})`.as(
            "data",
          ),
          createdAt: sql<Date>`${Date.now()}`.as("created_at"),
        })
        .from(domainEvent)
        .where(and(eq(domainEvent.id, id), where)),
    ),
  );
}

/** Makes them due now, and starts their retries over. The caller runs the delivery. */
export async function resendDeliveries(
  db: Database,
  tenantId: string,
  userId: string,
  requested: string[],
): Promise<number> {
  await requireErp(db, tenantId);
  const ids = [...new Set(requested)];
  await requireEvents(db, tenantId, ids);
  const where = and(filterOnly(domainEvent.tenantId, tenantId), isPending);
  const [updated] = await db.batch([
    db
      .update(domainEvent)
      .set({ nextDeliveryAt: new Date(), deliveryAttempts: 0 })
      .where(and(inArray(domainEvent.id, ids), where))
      .returning({ id: domainEvent.id }),
    ...audit(db, userId, "erp_resend", ids, where),
  ]);
  if (updated.length === 0) fail(409, NO_LONGER_PENDING);
  return updated.length;
}

/** Sends or leaves out sales issued before the ERP was enabled. Their voids follow them (see `classify`). */
export async function decideDeliveries(
  db: Database,
  tenantId: string,
  userId: string,
  { ids: requested, send, from }: DecideErpDeliveriesRequest,
): Promise<number> {
  const enabledAt = await requireErp(db, tenantId);
  const ids = [...new Set(requested)];
  await requireEvents(db, tenantId, ids);
  const decidable = and(
    filterOnly(domainEvent.tenantId, tenantId),
    eq(domainEvent.type, ISSUED),
    eq(domainEvent.deliveryHold, from),
    // The history is skipped too, and is not for sending. Those in review are not checked: they would
    // be stuck if the ERP was disabled and enabled again.
    from === "skipped"
      ? exists(
          db
            .select({ one: sql`1` })
            .from(saleNote)
            .where(and(eq(saleNote.id, domainEvent.aggregateId), gte(saleNote.receivedAt, enabledAt))),
        )
      : undefined,
  );
  const [first, ...rest] = audit(db, userId, send ? "erp_send" : "erp_skip", ids, decidable);
  if (!first) return 0;
  const decided = db
    .select({ saleNoteId: domainEvent.aggregateId })
    .from(domainEvent)
    .where(and(inArray(domainEvent.id, ids), eq(domainEvent.type, ISSUED), isNull(domainEvent.deliveryHold)));
  const results: unknown[] = await db.batch([
    first,
    ...rest,
    db
      .update(domainEvent)
      .set(send ? { deliveryHold: null, nextDeliveryAt: new Date() } : { deliveryHold: "skipped" })
      .where(and(inArray(domainEvent.id, ids), decidable))
      .returning({ id: domainEvent.id }),
    // A void left out with its sale goes out with it too: it is classified again.
    db
      .update(domainEvent)
      .set({ deliveryHold: null })
      .where(
        and(
          eq(domainEvent.tenantId, tenantId),
          eq(domainEvent.type, VOIDED),
          eq(domainEvent.deliveryHold, "skipped"),
          inArray(domainEvent.aggregateId, decided),
        ),
      ),
  ]);
  const changed = (results[ids.length] as unknown[]).length;
  if (changed === 0) fail(409, NO_LONGER_PENDING);
  return changed;
}
