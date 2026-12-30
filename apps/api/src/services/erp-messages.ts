import { createMessage, type Message, type SaleItem } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/db";
import { and, asc, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { filterOnly } from "../lib/sql";
import { parseConfig } from "./connectors";

const {
  connector,
  paymentMethod,
  product,
  register,
  saleNote,
  saleNoteItem,
  saleNotePayment,
  store,
  tenantSettings,
  user,
} = schema;

type EventRow = typeof schema.domainEvent.$inferSelect;

/** `connector.config.provider` of the catalog that comes from the ERP. */
export const ERP_PROVIDER = "erp";

const voider = alias(user, "voider");
const named = (id: string, name: string) => ({ id, name });

/** Everything the messages about these sales say, read in a few queries for all of them. */
export async function loadSales(db: Database, tenantId: string, saleIds: string[]) {
  const [sales, items, payments, [settings]] = await Promise.all([
    db
      .select({
        sale: saleNote,
        storeName: store.name,
        registerName: register.name,
        sellerName: user.name,
        voiderName: voider.name,
      })
      .from(saleNote)
      .innerJoin(store, eq(store.id, saleNote.storeId))
      .innerJoin(register, eq(register.id, saleNote.registerId))
      .innerJoin(user, eq(user.id, saleNote.sellerId))
      .leftJoin(voider, eq(voider.id, saleNote.voidedBy))
      .where(and(filterOnly(saleNote.tenantId, tenantId), inArray(saleNote.id, saleIds))),
    db
      .select({ item: saleNoteItem, externalId: product.externalId, config: connector.config })
      .from(saleNoteItem)
      .leftJoin(product, eq(product.id, saleNoteItem.productId))
      .leftJoin(connector, eq(connector.id, product.connectorId))
      .where(and(filterOnly(saleNoteItem.tenantId, tenantId), inArray(saleNoteItem.saleNoteId, saleIds)))
      .orderBy(asc(saleNoteItem.position)),
    db
      .select({ payment: saleNotePayment, kind: paymentMethod.kind })
      .from(saleNotePayment)
      .innerJoin(paymentMethod, eq(paymentMethod.id, saleNotePayment.paymentMethodId))
      .where(and(filterOnly(saleNotePayment.tenantId, tenantId), inArray(saleNotePayment.saleNoteId, saleIds))),
    db
      .select({ pricesIncludeIgv: tenantSettings.pricesIncludeIgv })
      .from(tenantSettings)
      .where(eq(tenantSettings.tenantId, tenantId)),
  ]);
  return new Map(
    sales.map((row) => [
      row.sale.id,
      {
        ...row,
        items: items.filter(({ item }) => item.saleNoteId === row.sale.id),
        payments: payments.filter(({ payment }) => payment.saleNoteId === row.sale.id),
        pricesIncludeIgv: settings?.pricesIncludeIgv ?? true,
      },
    ]),
  );
}

export type LoadedSales = Awaited<ReturnType<typeof loadSales>>;
type LoadedSale = NonNullable<ReturnType<LoadedSales["get"]>>;

/** What the seller chose. A later link of a free-text item does not change it. */
function itemSource({ item, externalId, config }: LoadedSale["items"][number]): Pick<SaleItem, "source" | "productId"> {
  if (item.productId === null) return { source: "free_text", productId: null };
  const fromErp = parseConfig({ config })?.provider === ERP_PROVIDER && z.uuid().safeParse(externalId).success;
  return fromErp ? { source: "erp", productId: externalId } : { source: "other", productId: null };
}

/** Throws when the sale does not fit the contract. */
export function buildMessage(event: EventRow, sales: LoadedSales): Message {
  const loaded = sales.get(event.aggregateId);
  if (!loaded) throw new Error("The sale does not exist");
  const { sale } = loaded;
  const envelope = {
    id: event.id,
    version: 1 as const,
    tenantId: event.tenantId,
    occurredAt: event.createdAt.toISOString(),
  };
  const common = {
    saleNoteId: sale.id,
    series: sale.series,
    number: sale.number,
    store: named(sale.storeId, loaded.storeName),
  };

  if (event.type === "sale_note.voided") {
    if (!sale.voidedAt) throw new Error("The sale of a void is not voided");
    return createMessage({
      ...envelope,
      type: "sale_note.voided",
      data: {
        ...common,
        reason: sale.voidReason ?? "",
        // The void of a sale left out for good is not sent (see `classify`).
        saleWasSent: true,
        voidedBy: sale.voidedBy ? named(sale.voidedBy, loaded.voiderName ?? "") : null,
        voidedAt: sale.voidedAt.toISOString(),
      },
    });
  }

  const hasCustomer = sale.customerDocType || sale.customerDocNumber || sale.customerName;
  return createMessage({
    ...envelope,
    type: "sale_note.issued",
    data: {
      ...common,
      register: named(sale.registerId, loaded.registerName),
      seller: named(sale.sellerId, loaded.sellerName),
      customer: hasCustomer
        ? {
            docType: sale.customerDocType as "dni" | "ruc" | "ce" | "passport" | null,
            docNumber: sale.customerDocNumber,
            name: sale.customerName,
          }
        : null,
      // Registers cannot ask for a boleta or a factura yet.
      requestedDocument: null,
      currency: "PEN",
      pricesIncludeIgv: loaded.pricesIncludeIgv,
      items: loaded.items.map((row) => ({
        id: row.item.id,
        ...itemSource(row),
        description: row.item.description,
        quantity: row.item.quantity,
        unitPrice: row.item.unitPrice,
        discount: row.item.discount,
        total: row.item.total,
      })),
      subtotal: sale.subtotal,
      itemsDiscount: sale.itemsDiscount,
      discount: sale.discount,
      total: sale.total,
      payments: loaded.payments.map(({ payment, kind }) => ({
        id: payment.id,
        kind,
        methodName: payment.paymentMethodName,
        amount: payment.amount,
        reference: payment.reference,
      })),
      note: sale.note,
      issuedAt: sale.issuedAt.toISOString(),
      receivedAt: sale.receivedAt.toISOString(),
    },
  });
}
