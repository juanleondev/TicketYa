import { parseMessage } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/erp-db";
import { centsToAmount } from "@ticketya/erp-db/decimal";
import { limaDayRange } from "@ticketya/shared";
import { and, asc, eq, gte, lt, lte, type SQL, sql } from "drizzle-orm";
import type { BranchAccess } from "../lib/branch-access";
import { fail } from "../lib/errors";
import type {
  RegisterSale,
  RegisterSaleListQuery,
  RegisterSaleSummary,
  RegisterSalesResponse,
} from "../schemas/register-sales";

const { registerSale, registerSaleItem, registerSaleLink, salesDocument, ticketyaMessage } = schema;
type Reader = Pick<Database, "select">;
type Row = typeof registerSale.$inferSelect;

export const SALE_NOT_FOUND = "Venta no encontrada.";

const hasProblem = sql`(${registerSale.voidedAt} is null and exists (select 1 from ${registerSaleItem}
  where ${registerSaleItem.tenantId} = ${registerSale.tenantId}
    and ${registerSaleItem.registerSaleId} = ${registerSale.id} and ${registerSaleItem.problem} is not null
    and not coalesce((select ${registerSaleLink.source} = 'none' or ${registerSaleLink.productId} is not null
      from ${registerSaleLink}
      where ${registerSaleLink.tenantId} = ${registerSale.tenantId}
        and ${registerSaleLink.saleNoteId} = ${registerSale.saleNoteId}
        and ${registerSaleLink.itemId} = ${registerSaleItem.itemId}
      order by ${registerSaleLink.linkedAt} desc, ${registerSaleLink.messageId} desc limit 1), false)))`;
/** Nested, because Drizzle drops the table of the columns it finds directly in a selected `sql`. */
const needsReview = sql<boolean>`${hasProblem}`;

/** Its document, or the credit note of its void that could not be issued. */
const awaitsDocument = sql`((${registerSale.status} = 'to_invoice' and ${registerSale.requestedDocument} is not null)
  or (${registerSale.status} = 'void_pending' and ${registerSale.documentProblem} is not null))`;

const ofSale = and(eq(salesDocument.tenantId, registerSale.tenantId), eq(salesDocument.id, registerSale.documentId));
const documentFields = {
  id: salesDocument.id,
  type: salesDocument.type,
  series: salesDocument.series,
  number: salesDocument.number,
  status: salesDocument.status,
};

type Document = NonNullable<RegisterSaleSummary["document"]>;
type AnyDocument = Pick<typeof salesDocument.$inferSelect, "id" | "type" | "series" | "number" | "status">;

function toSummary(row: Row, document: AnyDocument | null, review: boolean): RegisterSaleSummary {
  const { id, saleNoteId, series, number, storeId, storeName, branchId, status, waitingReason, total } = row;
  return {
    ...{ id, saleNoteId, series, number, branchId, status, waitingReason, total },
    store: { id: storeId, name: storeName },
    soldAt: row.soldAt?.toISOString() ?? null,
    receivedAt: row.createdAt.toISOString(),
    requestedDocument: row.requestedDocument,
    // Never a credit note: `issueFor` issues what the customer asked for.
    document: document && { ...document, type: document.type as Document["type"] },
    documentProblem: row.documentProblem && { code: row.documentProblem, message: row.documentProblemDetail ?? "" },
    needsReview: review,
    void: row.voidedAt && { at: row.voidedAt.toISOString(), reason: row.voidReason ?? "", by: row.voidedBy },
  };
}

/** Newest first. The sales without a branch are only for who reads every branch: nobody knows whose they are. */
export async function listRegisterSales(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { page, pageSize, ...query }: RegisterSaleListQuery,
): Promise<RegisterSalesResponse> {
  const [series, number] = query.number?.split("-") ?? [];
  const is = (value: "true" | "false" | undefined, condition: SQL) =>
    value && (value === "true" ? condition : sql`not ${condition}`);
  const where = and(
    eq(registerSale.tenantId, tenantId),
    branches.where(registerSale.branchId, query.branchId),
    query.status ? eq(registerSale.status, query.status) : undefined,
    series ? eq(registerSale.series, series) : undefined,
    number ? eq(registerSale.number, Number(number)) : undefined,
    query.from ? gte(registerSale.soldAt, limaDayRange(query.from, query.from).start) : undefined,
    query.to ? lt(registerSale.soldAt, limaDayRange(query.to, query.to).end) : undefined,
    is(query.needsReview, hasProblem),
    is(query.awaitingDocument, awaitsDocument),
  );
  const [total, rows] = await Promise.all([
    db.$count(registerSale, where),
    db
      .select({ sale: registerSale, document: documentFields, review: needsReview })
      .from(registerSale)
      .leftJoin(salesDocument, ofSale)
      .where(where)
      // First those whose void came alone: they have no date.
      .orderBy(sql`${registerSale.soldAt} desc nulls first`, sql`${registerSale.id} desc`)
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { page, pageSize, total, sales: rows.map(({ sale, document, review }) => toSummary(sale, document, review)) };
}

export async function getRegisterSale(
  db: Reader,
  tenantId: string,
  branches: BranchAccess,
  id: string,
): Promise<RegisterSale> {
  const [row] = await db
    .select({ sale: registerSale, document: documentFields, review: needsReview })
    .from(registerSale)
    .leftJoin(salesDocument, ofSale)
    .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.id, id), branches.where(registerSale.branchId)));
  if (!row) fail(404, SALE_NOT_FOUND);
  const { sale } = row;
  const items = await readItems(db, tenantId, sale);
  const message = await findMessage(db, tenantId, sale.saleNoteId);
  return {
    ...toSummary(sale, row.document, row.review),
    discount: sale.discount,
    pricesIncludeIgv: sale.pricesIncludeIgv,
    register: message?.register.name ?? null,
    seller: message?.seller.name ?? null,
    customer: message?.customer ?? null,
    note: message?.note ?? null,
    items: items.map(({ stockLine: _, ...item }) => item),
    payments: (message?.payments ?? []).map(({ kind, methodName, amount, reference }) => ({
      ...{ kind, methodName, reference },
      amount: centsToAmount(amount),
    })),
  };
}

export type SaleItem = RegisterSale["items"][number] & {
  /** `source_line` of its stock movement. */
  stockLine: string;
};

const LINK_PROBLEMS = { erp: "unknown_product", other: "other_catalog", none: null } as const;

/** The lines of a sale, in order, with what the newest link of each says. A line sold as a product is never linked. */
export async function readItems(
  db: Reader,
  tenantId: string,
  { id, saleNoteId }: Pick<Row, "id" | "saleNoteId">,
  /** Without the links made after it. */
  until?: Date | null,
): Promise<SaleItem[]> {
  const items = await db
    .select()
    .from(registerSaleItem)
    .where(and(eq(registerSaleItem.tenantId, tenantId), eq(registerSaleItem.registerSaleId, id)))
    .orderBy(asc(registerSaleItem.position));
  const links = await db
    .select()
    .from(registerSaleLink)
    .where(
      and(
        eq(registerSaleLink.tenantId, tenantId),
        eq(registerSaleLink.saleNoteId, saleNoteId),
        until ? lte(registerSaleLink.linkedAt, until) : undefined,
      ),
    )
    .orderBy(asc(registerSaleLink.linkedAt), asc(registerSaleLink.messageId));
  // The last one stays.
  const newest = new Map(links.map((link) => [link.itemId, link]));
  return items.map(({ itemId, description, quantity, unitPrice, discount, total, ...item }) => {
    const link = item.productId ? undefined : newest.get(itemId);
    const { productId, problem } = link
      ? { productId: link.productId, problem: link.productId ? null : LINK_PROBLEMS[link.source] }
      : item;
    const stockLine = link?.id ?? itemId;
    return { id: itemId, productId, problem, description, quantity, unitPrice, discount, total, stockLine };
  });
}

/** What TicketYa sent about the sale: the first message counts. Null while only its void has come. */
export async function findMessage(db: Reader, tenantId: string, saleNoteId: string) {
  const [row] = await db
    .select()
    .from(ticketyaMessage)
    .where(
      and(
        eq(ticketyaMessage.tenantId, tenantId),
        eq(ticketyaMessage.saleNoteId, saleNoteId),
        eq(ticketyaMessage.type, "sale_note.issued"),
      ),
    )
    .orderBy(asc(ticketyaMessage.createdAt), asc(ticketyaMessage.id))
    .limit(1);
  if (!row) return null;
  const message = parseMessage({ ...row, id: row.messageId, occurredAt: row.occurredAt.toISOString() });
  if (message.type !== "sale_note.issued") throw new Error("The ledger gave another message");
  return message.data;
}
