import { schema } from "@ticketya/erp-db";
import { type SQL, type SQLWrapper, sql } from "drizzle-orm";

const { registerSale, registerSaleDocument } = schema;

/**
 * Whether what was paid for a document is not money to give back here: that of a sale void in TicketYa was given back
 * at the register, and that of one that stands is still paid, whatever happened to its document. Nested in an
 * `sql`, because Drizzle drops the table of the columns it finds directly in a selected one.
 */
export const isRegisterMoney = (tenantId: SQLWrapper, documentId: SQLWrapper): SQL<boolean> =>
  sql<boolean>`${sql`exists (select 1 from ${registerSaleDocument}
    join ${registerSale} on ${registerSale.tenantId} = ${registerSaleDocument.tenantId}
      and ${registerSale.id} = ${registerSaleDocument.registerSaleId}
    where ${registerSaleDocument.tenantId} = ${tenantId}
      and ${registerSaleDocument.documentId} = ${documentId}
      and (${registerSale.voidedAt} is not null or ${registerSale.documentId} is distinct from ${documentId}))`}`;
