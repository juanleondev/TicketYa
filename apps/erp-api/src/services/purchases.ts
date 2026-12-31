import { type Database, schema } from "@ticketya/erp-db";
import { decimal, toAmount, toQuantity, toUnitPrice } from "@ticketya/erp-db/decimal";
import { limaDayRange, toLimaDateString } from "@ticketya/shared";
import { and, asc, desc, eq, gt, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { type BranchAccess, lockBranchRow } from "../lib/branch-access";
import { conflicts, fail } from "../lib/errors";
import type { Write } from "../lib/write";
import { isServiceUnit } from "../schemas/product-catalogs";
import {
  IGV_TOLERANCE,
  type ProductPurchasesQuery,
  type ProductPurchasesResponse,
  type Purchase,
  type PurchaseListQuery,
  type PurchaseSummary,
  type PurchasesResponse,
  purchaseAmounts,
  type SavePurchaseRequest,
  type SavePurchaseResponse,
  type VoidPurchaseResponse,
  type VoidRequest,
} from "../schemas/purchases";
import { holdActiveWarehouse } from "./branches";
import { rateForOperation } from "./exchange-rates";
import { findIgvRate } from "./igv-rates";
import { closePayable, openPayable } from "./payables";
import { holdProducts, holdSupplier, paddedCode, recordLastCosts } from "./products";
import { goodsMovedOn, movedBetween, moveStock, reverseStock } from "./stock";
import { activeNotes, creditNotesOf, returnedByLine } from "./supplier-credit-notes";
import { paymentsOf, payPurchase } from "./supplier-payments";
import { supplierRefundsOf } from "./supplier-refunds";

const { party, payable, product, purchase, purchaseLine, supplierCreditNote, supplierCreditNoteLine } = schema;
type PurchaseRow = typeof purchase.$inferSelect;
type LineRow = typeof purchaseLine.$inferSelect;
type Reader = Pick<Database, "select">;
type Products = Awaited<ReturnType<typeof holdProducts>>;

const NOT_FOUND = "Compra no encontrada.";
const ALREADY_VOID = "Esta compra ya está anulada.";

const onConflict = conflicts({
  purchase_document_idx: "Este documento del proveedor ya está en otra compra o borrador.",
});

const mine = (tenantId: string) => eq(purchase.tenantId, tenantId);
const linesOf = (tenantId: string, id: string) =>
  and(eq(purchaseLine.tenantId, tenantId), eq(purchaseLine.purchaseId, id), isNull(purchaseLine.deletedAt));

const supplierColumns = { id: party.id, name: party.name, docNumber: party.docNumber };
const ofSupplier = and(eq(party.tenantId, purchase.tenantId), eq(party.id, purchase.supplierId));

function toSummary(row: PurchaseRow, supplier: PurchaseSummary["supplier"]): PurchaseSummary {
  const { tenantId: _t, supplierId: _s, deletedBy: _d, ...rest } = row;
  return {
    ...rest,
    supplier,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    registeredAt: row.registeredAt?.toISOString() ?? null,
    voidedAt: row.voidedAt?.toISOString() ?? null,
    deletedAt: row.deletedAt?.toISOString() ?? null,
  };
}

/** Drafts without a date first, then the newest. */
export async function listPurchases(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { branchId, supplierId, status, currency, number, from, to, page, pageSize }: PurchaseListQuery,
): Promise<PurchasesResponse> {
  const where = and(
    mine(tenantId),
    isNull(purchase.deletedAt),
    branches.where(purchase.branchId, branchId),
    supplierId ? eq(purchase.supplierId, supplierId) : undefined,
    status ? eq(purchase.status, status) : undefined,
    currency ? eq(purchase.currency, currency) : undefined,
    number &&
      or(
        ...number.map((one) =>
          and(eq(purchase.number, one.number), one.series ? eq(purchase.series, one.series) : undefined),
        ),
      ),
    from ? gte(purchase.issueDate, from) : undefined,
    to ? lte(purchase.issueDate, to) : undefined,
  );
  const [total, rows] = await Promise.all([
    db.$count(purchase, where),
    db
      .select({ row: purchase, supplier: supplierColumns })
      .from(purchase)
      .leftJoin(party, ofSupplier)
      .where(where)
      .orderBy(desc(purchase.issueDate), desc(purchase.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { page, pageSize, total, purchases: rows.map(({ row, supplier }) => toSummary(row, supplier)) };
}

/**
 * From whom a product was bought, when and at what cost, with IGV. Newest first, as for the last cost. Only what
 * counts: no drafts or voids.
 */
export async function listProductPurchases(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { productId, branchId, page, pageSize }: ProductPurchasesQuery,
): Promise<ProductPurchasesResponse> {
  const where = and(
    eq(purchaseLine.tenantId, tenantId),
    eq(purchaseLine.productId, productId),
    isNull(purchaseLine.deletedAt),
    eq(purchase.status, "registered"),
    branches.where(purchase.branchId, branchId),
  );
  const ofLine = and(eq(purchase.tenantId, purchaseLine.tenantId), eq(purchase.id, purchaseLine.purchaseId));
  const returned = db
    .select({ quantity: sql`sum(${supplierCreditNoteLine.quantity})` })
    .from(supplierCreditNoteLine)
    .innerJoin(
      supplierCreditNote,
      and(
        eq(supplierCreditNote.tenantId, supplierCreditNoteLine.tenantId),
        eq(supplierCreditNote.id, supplierCreditNoteLine.creditNoteId),
      ),
    )
    .where(
      and(
        eq(supplierCreditNoteLine.tenantId, purchaseLine.tenantId),
        eq(supplierCreditNoteLine.purchaseLineId, purchaseLine.id),
        isNull(supplierCreditNote.voidedAt),
        isNull(supplierCreditNote.deletedAt),
      ),
    );
  const [[count], rows] = await Promise.all([
    db.select({ total: sql<number>`count(*)::int` }).from(purchaseLine).innerJoin(purchase, ofLine).where(where),
    db
      .select({
        line: purchaseLine,
        row: purchase,
        supplier: supplierColumns,
        returned: sql<string>`coalesce((${returned}), 0)`,
      })
      .from(purchaseLine)
      .innerJoin(purchase, ofLine)
      .innerJoin(party, ofSupplier)
      .where(where)
      .orderBy(desc(purchase.issueDate), desc(purchase.registeredAt), desc(purchase.id), desc(purchaseLine.position))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return {
    page,
    pageSize,
    total: count?.total ?? 0,
    lines: rows.map(({ line, row, supplier, returned }) => {
      const { id, branchId, documentType, series, number, currency, issueDate, igvRate } = row;
      if (!issueDate || !igvRate || !line.netCostPen) throw new Error("A registered purchase is not complete");
      const factor = decimal(line.igvType === "taxed" ? igvRate : "0")
        .div("100")
        .plus("1");
      return {
        id: line.id,
        purchase: { id, branchId, documentType, series, number, currency, issueDate, supplier },
        unitName: line.unitName,
        quantity: line.quantity,
        returned: toQuantity(returned),
        costPen: toUnitPrice(decimal(line.netCostPen).times(factor)),
        costUsd: line.netCostUsd && toUnitPrice(decimal(line.netCostUsd).times(factor)),
      };
    }),
  };
}

/** Also finds deleted drafts. */
export async function getPurchase(db: Reader, tenantId: string, branches: BranchAccess, id: string): Promise<Purchase> {
  const [found] = await db
    .select({ row: purchase, supplier: supplierColumns })
    .from(purchase)
    .leftJoin(party, ofSupplier)
    .where(and(mine(tenantId), eq(purchase.id, id), branches.where(purchase.branchId)));
  if (!found) fail(404, NOT_FOUND);
  const lines = await db
    .select({ line: purchaseLine, code: product.code })
    .from(purchaseLine)
    .innerJoin(product, and(eq(product.tenantId, purchaseLine.tenantId), eq(product.id, purchaseLine.productId)))
    .where(linesOf(tenantId, id))
    .orderBy(asc(purchaseLine.position));
  const [debt] = await db
    .select({ id: payable.id, dueDate: payable.dueDate, amount: payable.amount, balance: payable.balance })
    .from(payable)
    .where(and(eq(payable.tenantId, tenantId), eq(payable.purchaseId, id), isNull(payable.deletedAt)));
  const creditNotes = await creditNotesOf(db, tenantId, id);
  const returned = returnedByLine(creditNotes);
  return {
    ...toSummary(found.row, found.supplier),
    lines: lines.map(({ line, code }) => ({
      id: line.id,
      productId: line.productId,
      productCode: paddedCode(code),
      productName: line.productName,
      unitName: line.unitName,
      igvType: line.igvType,
      quantity: line.quantity,
      returned: toQuantity(returned.get(line.id) ?? "0"),
      unitCost: line.unitCost,
      netCostPen: line.netCostPen,
      netCostUsd: line.netCostUsd,
    })),
    creditNotes,
    payments: await paymentsOf(db, tenantId, id),
    refunds: await supplierRefundsOf(db, tenantId, id),
    payable: debt ?? null,
  };
}

const addDays = (day: string, days: number) => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);

/** A paper without tax value charges no IGV: what it says is what is owed. */
const defaultIgvType = ({ documentType }: SavePurchaseRequest, ofProduct: NonNullable<LineRow["igvType"]> = "taxed") =>
  documentType === "other" ? "unaffected" : ofProduct;

/** What registering adds to a draft: dates, rates and amounts. */
async function complete({ tx, tenantId }: Write, input: SavePurchaseRequest, products: Products) {
  const today = toLimaDateString(new Date());
  const { issueDate, currency, discount } = input;
  const receivedDate = input.receivedDate ?? today;
  // The schema checked it.
  if (!issueDate) throw new Error("A purchase needs its date");
  if (issueDate > today) fail(400, "La fecha de emisión no puede ser futura.");
  if (receivedDate > today) fail(400, "La fecha de ingreso no puede ser futura.");
  const igvRate = (await findIgvRate(tx, tenantId, issueDate))?.percentage;
  if (!igvRate) fail(409, "No hay una tasa de IGV para la fecha de emisión.");
  const found = input.exchangeRate ? null : await rateForOperation(tx, tenantId, { currency, date: issueDate });
  const exchangeRate = input.exchangeRate ?? found?.rate.sell ?? null;

  const lines = input.lines.map(({ productId, quantity, unitCost, igvType }) => ({
    quantity,
    unitCost: unitCost ?? "0",
    igvType: igvType ?? defaultIgvType(input, products.get(productId)?.igvType),
  }));
  const { gross, less, ...calculated } = purchaseAmounts(lines, discount, igvRate);
  if (decimal(calculated.base).lt("0")) fail(400, "El descuento no puede ser mayor que el importe de los productos.");
  const igv = toAmount(input.igv ?? calculated.igv);
  if (decimal(igv).minus(decimal(calculated.igv)).abs().gt(decimal(IGV_TOLERANCE))) {
    fail(400, `El IGV del documento no coincide con el calculado, ${calculated.igv}. Revisa cantidades y costos.`);
  }
  const amounts = { ...calculated, igv, total: toAmount(decimal(calculated.base).plus(decimal(igv))) };
  const netCosts = lines.map(({ unitCost }) => {
    const net = gross.eq("0") ? decimal(unitCost) : decimal(unitCost).times(gross.minus(less)).div(gross);
    return {
      netCostPen: toUnitPrice(exchangeRate ? net.times(decimal(exchangeRate)) : net),
      netCostUsd: currency === "USD" ? toUnitPrice(net) : null,
    };
  });
  return {
    header: { ...amounts, issueDate, receivedDate, igvRate, exchangeRate },
    netCosts,
    notice: found?.notice,
  };
}

/**
 * The last cost of a product is the one of its latest purchase that is not void: the last issue date, and
 * then the last one registered. So neither an old document typed late nor a void leaves a wrong cost. What
 * came for free does not count. Hold the products with "no key update" first.
 */
async function refreshLastCosts(w: Write, products: Products): Promise<void> {
  const { tx, tenantId } = w;
  const latest = await tx
    .selectDistinctOn([purchaseLine.productId], {
      productId: purchaseLine.productId,
      pen: purchaseLine.netCostPen,
      usd: purchaseLine.netCostUsd,
    })
    .from(purchaseLine)
    .innerJoin(purchase, and(eq(purchase.tenantId, purchaseLine.tenantId), eq(purchase.id, purchaseLine.purchaseId)))
    .where(
      and(
        eq(purchaseLine.tenantId, tenantId),
        inArray(purchaseLine.productId, [...products.keys()]),
        isNull(purchaseLine.deletedAt),
        eq(purchase.status, "registered"),
        gt(purchaseLine.netCostPen, "0"),
      ),
    )
    .orderBy(
      purchaseLine.productId,
      desc(purchase.issueDate),
      desc(purchase.registeredAt),
      desc(purchase.id),
      desc(purchaseLine.position),
    );
  const costs = new Map(latest.map(({ productId, pen, usd }) => [productId, { pen, usd }]));
  const changed = [...products].flatMap(([id, { lastCostPen, lastCostUsd }]) => {
    const cost = costs.get(id) ?? { pen: null, usd: null };
    return cost.pen === lastCostPen && cost.usd === lastCostUsd ? [] : [[id, cost] as const];
  });
  await recordLastCosts(w, new Map(changed));
}

async function replaceLines(
  { tx, tenantId, userId }: Write,
  purchaseId: string,
  values: Omit<typeof purchaseLine.$inferInsert, "tenantId" | "purchaseId" | "position">[],
) {
  const before = await tx
    .update(purchaseLine)
    .set({ deletedAt: new Date(), deletedBy: userId })
    .where(linesOf(tenantId, purchaseId))
    .returning();
  const after =
    values.length === 0
      ? []
      : await tx
          .insert(purchaseLine)
          .values(values.map((line, index) => ({ ...line, tenantId, purchaseId, position: index + 1 })))
          .returning();
  return { before, after };
}

/** What the audit log keeps of the lines. */
const auditLines = (lines: LineRow[]) =>
  lines
    .sort((a, b) => a.position - b.position)
    .map(({ productId, productName, quantity, unitCost, igvType }) => ({
      productId,
      productName,
      quantity,
      unitCost,
      igvType,
    }));

/**
 * Creates a purchase, or saves again a draft, as it was at `updatedAt`. Registering moves the stock, the costs
 * and the debt.
 */
export async function savePurchase(
  w: Write,
  input: SavePurchaseRequest,
  draft?: { id: string; updatedAt: string },
): Promise<SavePurchaseResponse> {
  const { tx, tenantId, userId, audit } = w;
  const before = draft && (await lockBranchRow(w, purchase, draft.id, NOT_FOUND));
  if (before?.status === "void") fail(409, ALREADY_VOID);
  if (before && before.status !== "draft") {
    fail(
      409,
      "Esta compra ya está registrada y no se puede cambiar. Si tiene un error, anúlala y regístrala de nuevo.",
    );
  }
  // Saving replaces everything, so what someone else added meanwhile would be lost.
  if (before && draft && before.updatedAt.getTime() !== Date.parse(draft.updatedAt)) {
    fail(409, "Alguien cambió este borrador mientras lo editabas. Vuelve a abrirlo para ver sus cambios.");
  }
  const products = await holdProducts(
    tx,
    tenantId,
    input.lines.map((line) => line.productId),
    { lock: input.draft ? "share" : "no key update" },
  );
  if (input.supplierId) await holdSupplier(tx, tenantId, input.supplierId);
  const { branchId } = await holdActiveWarehouse(w, input.warehouseId);
  const completed = input.draft ? undefined : await complete(w, input, products);

  const { draft: _draft, lines: _lines, seenIn, countedProductIds, countsSeen, payment, ...fields } = input;
  const values = {
    ...fields,
    branchId,
    ...(completed && {
      ...completed.header,
      status: "registered" as const,
      registeredAt: new Date(),
      registeredBy: userId,
    }),
  };
  const [row] = await (before
    ? tx
        .update(purchase)
        .set(values)
        .where(and(mine(tenantId), eq(purchase.id, before.id)))
        .returning()
    : tx
        .insert(purchase)
        .values({ status: "draft", ...values, tenantId, createdBy: userId })
        .returning()
  ).catch(onConflict);
  if (!row) throw new Error("The purchase was not saved");

  const lines = await replaceLines(
    w,
    row.id,
    input.lines.map(({ productId, quantity, unitCost, igvType }, index) => {
      const found = products.get(productId);
      if (!found) throw new Error("A product was not held");
      return {
        productId,
        productName: found.name,
        unitName: found.unit.name,
        igvType: igvType ?? (completed ? defaultIgvType(input, found.igvType) : null),
        quantity,
        unitCost,
        ...completed?.netCosts[index],
      };
    }),
  );

  if (completed) {
    const { supplierId, total } = row;
    if (!supplierId || !total) throw new Error("A registered purchase is not complete");
    const { issueDate, receivedDate } = completed.header;
    await openPayable(w, {
      branchId,
      supplierId,
      purchaseId: row.id,
      currency: row.currency,
      dueDate: addDays(issueDate, row.paymentTermDays),
      amount: total,
    });
    if (payment) await payPurchase(w, row.id, { ...payment, paidDate: issueDate });
    const { start: since, end: until } = limaDayRange(receivedDate, receivedDate);
    const productIds = [...products.keys()];
    const occurredAt = await movedBetween(
      w,
      { warehouseId: row.warehouseId, productIds, since, until },
      { seenIn, countedProductIds, countsSeen },
      goodsMovedOn(receivedDate) ?? row.registeredAt ?? undefined,
    );
    await moveStock(
      w,
      { type: "purchase", id: row.id, occurredAt },
      lines.after
        // A service, such as the freight, has a cost but no stock.
        .filter((line) => !isServiceUnit(products.get(line.productId)?.unit.sunatCode ?? ""))
        .map((line) => ({
          line: line.id,
          productId: line.productId,
          warehouseId: row.warehouseId,
          reason: "purchase",
          quantity: line.quantity,
          unitCost: line.netCostPen,
        })),
    );
    await refreshLastCosts(w, products);
  }
  await audit({
    action: completed ? "purchase.registered" : before ? "purchase.updated" : "purchase.drafted",
    entity: "purchase",
    entityId: row.id,
    before: before && { ...before, lines: auditLines(lines.before) },
    after: { ...row, lines: auditLines(lines.after) },
  });
  return { purchase: await getPurchase(tx, tenantId, w.branches, row.id), notice: completed?.notice ?? null };
}

/** Only a draft. */
export async function deletePurchase(w: Write, id: string): Promise<void> {
  const before = await lockBranchRow(w, purchase, id, NOT_FOUND);
  if (before.status === "void") fail(409, ALREADY_VOID);
  if (before.status !== "draft") fail(409, "Solo puedes eliminar un borrador. Una compra registrada se anula.");
  const [after] = await w.tx
    .update(purchase)
    .set({ deletedAt: new Date(), deletedBy: w.userId })
    .where(and(mine(w.tenantId), eq(purchase.id, id)))
    .returning();
  await w.audit({ action: "purchase.deleted", entity: "purchase", entityId: id, before, after });
}

/** Undoes the stock, the debt and the last cost. The purchase and everything it did stay. */
export async function voidPurchase(w: Write, id: string, { reason }: VoidRequest): Promise<VoidPurchaseResponse> {
  const { tx, tenantId, userId, audit } = w;
  const before = await lockBranchRow(w, purchase, id, NOT_FOUND);
  if (before.status === "draft") fail(409, "Es un borrador: elimínalo en lugar de anularlo.");
  if (before.status === "void") fail(409, ALREADY_VOID);
  // Voiding takes out everything that was bought, so what went back would leave the stock twice.
  if (activeNotes(await creditNotesOf(tx, tenantId, id)).length > 0) {
    fail(409, "Esta compra tiene notas de crédito del proveedor. Anúlalas primero.");
  }
  if ((await paymentsOf(tx, tenantId, id)).some((payment) => !payment.voidedAt)) {
    fail(409, "Esta compra tiene pagos registrados. El dueño debe anularlos primero.");
  }
  await closePayable(w, id);
  const lines = await tx.select({ productId: purchaseLine.productId }).from(purchaseLine).where(linesOf(tenantId, id));
  const products = await holdProducts(
    tx,
    tenantId,
    lines.map((line) => line.productId),
    { lock: "no key update", includeInactive: true },
  );
  const [after] = await tx
    .update(purchase)
    .set({ status: "void", voidedAt: new Date(), voidedBy: userId, voidReason: reason })
    .where(and(mine(tenantId), eq(purchase.id, id)))
    .returning();
  const { shortages } = await reverseStock(w, { type: "purchase", id }, undefined, { neverMoved: true });
  await refreshLastCosts(w, products);
  await audit({ action: "purchase.voided", entity: "purchase", entityId: id, before, after });
  return { purchase: await getPurchase(tx, tenantId, w.branches, id), shortages };
}
