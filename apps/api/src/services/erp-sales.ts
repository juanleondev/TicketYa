import type { ErpDeliveryState, ErpSaleChecks } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/db";
import { and, asc, eq, gt, gte, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { ISSUED, VOIDED } from "./erp-delivery";
import { storeLabel } from "./stores";

const { domainEvent, saleNote, store, tenantSettings } = schema;

const PAGE = 1000;

type Event = Pick<typeof domainEvent.$inferSelect, "deliveryHold" | "confirmedAt"> | null;

function stateOf(event: Event): ErpDeliveryState {
  if (event?.confirmedAt) return "confirmed";
  return event?.deliveryHold === "review" ? "review" : "pending";
}

/** The sales that the ERP should have, by when they were issued, for its daily check. */
export async function listErpSales(
  db: Database,
  tenantId: string,
  { from, to, after, pageSize = PAGE }: { from: string; to: string; after?: string; pageSize?: number },
): Promise<ErpSaleChecks> {
  const issue = alias(domainEvent, "issue");
  const voiding = alias(domainEvent, "voiding");
  const eventOf = (event: typeof issue | typeof voiding, type: string) =>
    and(eq(event.tenantId, saleNote.tenantId), eq(event.aggregateId, saleNote.id), eq(event.type, type));
  const [time, id = ""] = after?.split("|") ?? [];
  const seen = new Date(Number(time));
  const rows = await db
    .select({
      sale: saleNote,
      storeName: storeLabel,
      // Drizzle gives null for the whole object when its first column is null.
      issue: { id: issue.id, deliveryHold: issue.deliveryHold, confirmedAt: issue.confirmedAt },
      voiding: { id: voiding.id, deliveryHold: voiding.deliveryHold, confirmedAt: voiding.confirmedAt },
    })
    .from(saleNote)
    .innerJoin(store, eq(store.id, saleNote.storeId))
    .leftJoin(issue, eventOf(issue, ISSUED))
    // Two people can void it at once, and leave two events: the first one counts, as in the ERP.
    .leftJoin(
      voiding,
      and(
        eventOf(voiding, VOIDED),
        sql`${voiding}.rowid = (select min(e.rowid) from ${domainEvent} e where e.tenant_id = ${saleNote.tenantId} and e.aggregate_id = ${saleNote.id} and e.type = ${VOIDED})`,
      ),
    )
    .leftJoin(tenantSettings, eq(tenantSettings.tenantId, saleNote.tenantId))
    .where(
      and(
        eq(saleNote.tenantId, tenantId),
        gte(saleNote.issuedAt, after ? seen : new Date(from)),
        lt(saleNote.issuedAt, new Date(to)),
        // One without an event was never sent: it has to come out.
        or(isNull(issue.deliveryHold), eq(issue.deliveryHold, "review")),
        // From before the ERP was enabled, and the delivery has not marked it yet.
        or(
          isNotNull(issue.confirmedAt),
          isNotNull(issue.deliveryHold),
          isNotNull(issue.nextDeliveryAt),
          isNull(tenantSettings.erpEnabledAt),
          gte(saleNote.receivedAt, tenantSettings.erpEnabledAt),
        ),
        after ? or(gt(saleNote.issuedAt, seen), gt(saleNote.id, id)) : undefined,
      ),
    )
    .orderBy(asc(saleNote.issuedAt), asc(saleNote.id))
    .limit(pageSize + 1);
  const page = rows.slice(0, pageSize);
  const last = rows.length > pageSize ? page.at(-1)?.sale : undefined;
  return {
    sales: page.map(({ sale, storeName, issue, voiding }) => ({
      saleNoteId: sale.id,
      series: sale.series,
      number: sale.number,
      store: { id: sale.storeId, name: storeName },
      issuedAt: sale.issuedAt.toISOString(),
      receivedAt: sale.receivedAt.toISOString(),
      total: sale.total,
      requestedDocument: sale.requestedDocument,
      delivery: stateOf(issue),
      void:
        sale.status === "voided"
          ? { at: (sale.voidedAt ?? sale.updatedAt).toISOString(), delivery: stateOf(voiding) }
          : null,
    })),
    next: last ? `${last.issuedAt.getTime()}|${last.id}` : null,
  };
}
