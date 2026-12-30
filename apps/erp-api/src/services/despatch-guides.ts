import { type Database, newId, schema } from "@ticketya/erp-db";
import { type Decimal, decimal, toQuantity } from "@ticketya/erp-db/decimal";
import type { Role } from "@ticketya/erp-db/roles";
import { isValidRuc, toLimaDateString } from "@ticketya/shared";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { type GuideRequestInput, guideRequestSchema } from "../einvoicing/guide";
import { InvalidRequestError, parseRequest } from "../einvoicing/provider";
import { type BranchAccess, lockBranchRow, systemBranches } from "../lib/branch-access";
import { matchesDocument } from "../lib/document-search";
import { fail } from "../lib/errors";
import { inSnapshot, lockRow } from "../lib/transaction";
import type { Write } from "../lib/write";
import type {
  DespatchGuide,
  DespatchGuideListQuery,
  DespatchGuideSummary,
  DespatchGuidesResponse,
  IssueDespatchGuideRequest,
  IssueDespatchGuideResponse,
  ToSendResponse,
  TransferGuideRequest,
} from "../schemas/despatch-guides";
import { isServiceUnit, SUNAT_UNITS } from "../schemas/product-catalogs";
import { holdActiveBranch } from "./branches";
import { hasOpenVoid, whatIsLeft } from "./credit-notes";
import { takeNumber } from "./document-series";
import { canBeInvoiced, invoicedOf, STANDING_STATUSES, stands } from "./guide-invoicing";
import { holdProducts } from "./products";
import { defaultWarehouse, holdCustomer, issuerCopies, type SalesDocumentRow } from "./sales-documents";
import { moveStock } from "./stock";

const { company, despatchGuide, despatchGuideLine, party, salesDocument, stockTransfer } = schema;
export type DespatchGuideRow = typeof despatchGuide.$inferSelect;
export type DespatchGuideLineRow = typeof despatchGuideLine.$inferSelect;
type RelatedDocument = DespatchGuide["salesDocument"];
type RelatedTransfer = DespatchGuide["transfer"];
type Branch = Awaited<ReturnType<typeof holdActiveBranch>>;
/** Everything saved of a guide, its lines in order. */
export interface SavedGuide {
  guide: DespatchGuideRow;
  lines: DespatchGuideLineRow[];
  salesDocument: RelatedDocument;
  transfer: RelatedTransfer;
  /** By line, what its facturas and boletas have. */
  invoiced: Map<string, Decimal>;
}

export const GUIDE_NOT_FOUND = "Guía no encontrada.";
/** Longest code SUNAT accepts in a line. */
const MAX_CODE_LENGTH = 30;

/**
 * Issues a sender's guide: stock, number, guide and lines, all or nothing. Like a sales document it is
 * saved as `pending` and never changes. The goods leave the stock now, unless they left with their factura
 * or boleta. The locks follow the order in "Stock" of the README.
 */
export async function issueDespatchGuide(
  w: Write,
  roles: readonly Role[],
  input: IssueDespatchGuideRequest,
): Promise<IssueDespatchGuideResponse> {
  const { tx, tenantId } = w;
  const { branchId, reason } = input;
  // Before anything else, so that nobody learns from the errors what another branch has.
  w.branches.assertCanWrite(branchId);

  // Without a sale behind it, it takes goods out like an adjustment does.
  if (reason.kind === "other" && reason.movesStock && !roles.some((role) => role === "owner" || role === "warehouse")) {
    fail(403, "Solo el almacén puede sacar productos sin una venta.");
  }
  const document = input.salesDocumentId ? await holdSalesDocument(w, input.salesDocumentId, input) : null;
  const products = await holdProducts(
    tx,
    tenantId,
    input.lines.flatMap(({ productId }) => productId ?? []),
    // They were already sold.
    { includeInactive: document !== null },
  );
  const recipient =
    reason.kind === "sale"
      ? await holdCustomer(w, input.recipientId, Boolean(document?.customerId))
      : await lockRow(tx, party, tenantId, input.recipientId, "Destinatario no encontrado.");
  const place = await holdActiveBranch(w, branchId);

  const copies = input.lines.map(({ productId, description, unit = "NIU", quantity }) => {
    const row = productId ? products.get(productId) : undefined;
    if (productId && !row) throw new Error("A product was not held");
    if (row) return copyOf(row, quantity, description);
    return {
      productId: null,
      code: null,
      sunatCode: null,
      description: description ?? "",
      unitName: SUNAT_UNITS[unit],
      unitSunatCode: unit,
      quantity: toQuantity(quantity),
    };
  });
  if (document) await assertInDocument(w, document, copies);

  const id = newId();
  const movesStock = reason.movesStock && document === null;
  const toMove = copies.flatMap(({ productId, quantity }, index) =>
    movesStock && productId ? [{ productId, quantity, line: String(index + 1) }] : [],
  );
  let shortages: IssueDespatchGuideResponse["shortages"] = [];
  if (toMove.length > 0) {
    const warehouseId = await defaultWarehouse(w, branchId);
    ({ shortages } = await moveStock(
      w,
      { type: "despatch_guide", id },
      toMove.map((line) =>
        reason.kind === "sale"
          ? { ...line, warehouseId, reason: "sale" as const }
          : { ...line, warehouseId, reason: "adjustment" as const, quantity: `-${line.quantity}` },
      ),
    ));
  }

  const saved = await saveGuide(w, input, {
    id,
    place,
    reason: reason.kind,
    reasonText: reason.kind === "other" ? reason.description : null,
    recipient,
    document,
    transfer: null,
    destination: input.destination,
    movesStock,
    lines: copies,
  });
  return { guide: toResponse(saved), shortages };
}

type Held = Awaited<ReturnType<typeof holdProducts>>;
function copyOf(row: Held extends Map<string, infer Row> ? Row : never, quantity: string, description = row.name) {
  if (isServiceUnit(row.unit.sunatCode)) fail(409, `"${row.name}" es un servicio: no va en una guía.`);
  return {
    productId: row.id,
    code: row.sku && row.sku.length <= MAX_CODE_LENGTH ? row.sku : String(row.code).padStart(6, "0"),
    sunatCode: row.sunatCode,
    description,
    unitName: row.unit.name,
    unitSunatCode: row.unit.sunatCode,
    quantity: toQuantity(quantity),
  };
}

type GuideContent = Pick<DespatchGuideRow, "id" | "reason" | "reasonText" | "movesStock"> & {
  /** Where the goods leave from. */
  place: Branch;
  /** Null: the company itself. */
  recipient: typeof party.$inferSelect | null;
  document: SalesDocumentRow | null;
  transfer: Pick<typeof stockTransfer.$inferSelect, "id" | "number"> | null;
  /** One of our branches, or somewhere else. */
  destination: Branch | { address: string; ubigeo: string };
  lines: Pick<
    DespatchGuideLineRow,
    "productId" | "code" | "sunatCode" | "description" | "unitName" | "unitSunatCode" | "quantity"
  >[];
};

/** Gives it a number and saves it. The last step: everything else must be locked, and the stock moved. */
async function saveGuide(
  w: Write,
  { transportDate, transport, grossWeight, packages, note }: TransferGuideRequest,
  { place, recipient, document, transfer, destination, lines: copies, ...content }: GuideContent,
): Promise<SavedGuide> {
  const { tx, tenantId, userId } = w;
  // After waiting for the others: at midnight the day may have changed.
  const issuedAt = new Date();
  const issueDate = toLimaDateString(issuedAt);
  if (transportDate < issueDate) fail(409, "La fecha del traslado no puede ser anterior a hoy.");
  if (transport.kind === "public" && !isValidRuc(transport.carrier.ruc)) {
    fail(409, "El RUC del transportista no existe. Revísalo.");
  }

  const { ruc, seriesId, series, number } = await takeNumber(w, place.id, "despatch_guide");
  // `takeNumber` holds the company, so this is still the one of that RUC.
  const [issuer] = await tx.select().from(company).where(eq(company.tenantId, tenantId));
  if (!issuer) throw new Error("The company is missing");
  if (content.reason === "sale" && recipient?.docType === "ruc" && recipient.docNumber === ruc) {
    fail(409, "El destinatario de una venta no puede ser tu propia empresa.");
  }
  if (transport.kind === "public" && transport.carrier.ruc === ruc) {
    fail(409, "El transportista no puede ser tu propia empresa. Elige transporte privado.");
  }
  const origin = addressOf(issuer, place);
  const ours = "establishmentCode" in destination;
  const arrival = ours ? addressOf(issuer, destination) : destination;

  const [guide] = await tx
    .insert(despatchGuide)
    .values({
      ...content,
      tenantId,
      branchId: place.id,
      seriesId,
      series,
      number,
      issuedAt,
      issueDate,
      issuedBy: userId,
      issuerRuc: ruc,
      ...issuerCopies(issuer, place),
      recipientId: recipient?.id,
      recipientDocType: recipient?.docType ?? "ruc",
      recipientDocNumber: recipient?.docNumber ?? ruc,
      recipientName: recipient?.name ?? issuer.legalName,
      salesDocumentId: document?.id,
      transferId: transfer?.id,
      transportDate,
      transport,
      grossWeight: grossWeight.value,
      weightUnit: grossWeight.unit,
      packages,
      originAddress: origin.address,
      originUbigeo: origin.ubigeo,
      destinationAddress: arrival.address,
      destinationUbigeo: arrival.ubigeo,
      destinationEstablishmentCode: ours ? destination.establishmentCode : null,
      note,
    })
    .returning();
  if (!guide) throw new Error("The guide was not inserted");
  const lines = await tx
    .insert(despatchGuideLine)
    .values(copies.map((line, index) => ({ ...line, tenantId, guideId: guide.id, position: index + 1 })))
    .returning();
  lines.sort((a, b) => a.position - b.position);

  const saved = {
    guide,
    lines,
    salesDocument: document && related(document),
    transfer: transfer && { id: transfer.id, number: transfer.number },
    invoiced: new Map(),
  };
  assertSunatTakesIt(saved);
  await w.audit({
    action: "despatch_guide.created",
    entity: "despatch_guide",
    entityId: guide.id,
    after: {
      ...guide,
      ...(document && { document: `${document.series}-${document.number}` }),
      ...(transfer && { transfer: transfer.number }),
    },
  });
  return saved;
}

/** Where a branch is, or why nothing can leave or arrive there. */
function addressOf(issuer: typeof company.$inferSelect, place: Branch) {
  const { issuerAddress: address, issuerUbigeo: ubigeo } = issuerCopies(issuer, place);
  if (address && ubigeo) return { address, ubigeo };
  // `issuerCopies` took them from the company.
  if (place.establishmentCode === "0000" && issuer.address) {
    fail(409, "Falta el ubigeo de tu empresa. Complétalo primero en sus datos.");
  }
  return fail(409, `Falta la dirección o el ubigeo de la sucursal "${place.name}". Complétalos primero.`);
}

/**
 * The guide of a transfer between branches, which the caller has locked with its products. The transfer moves the
 * stock, so the guide moves none. One at a time: another only when SUNAT refused the one before.
 */
export async function saveTransferGuide(
  w: Write,
  transfer: typeof stockTransfer.$inferSelect,
  lines: { productId: string; productName: string; quantity: string }[],
  input: TransferGuideRequest,
): Promise<DespatchGuide> {
  const { tx, tenantId } = w;
  if (transfer.fromBranchId === transfer.toBranchId) {
    fail(409, "Entre almacenes de la misma sucursal no hace falta una guía.");
  }
  const [current] = await standingGuidesOf(w, transfer.id);
  if (current) fail(409, `Este traslado ya tiene la guía ${current.series}-${current.number}.`);
  const ids = lines.map(({ productId }) => productId);
  const products = await holdProducts(tx, tenantId, ids, { includeInactive: true });
  // In the same order as `moveStock`. Whoever sends needs no access to the other branch.
  const places = new Map<string, Branch>();
  for (const id of [transfer.fromBranchId, transfer.toBranchId].sort()) {
    const branches = id === transfer.fromBranchId ? w.branches : systemBranches();
    places.set(id, await holdActiveBranch({ tx, tenantId, branches }, id));
  }
  const [place, destination] = [places.get(transfer.fromBranchId), places.get(transfer.toBranchId)];
  if (!place || !destination) throw new Error("A branch was not held");
  const saved = await saveGuide(w, input, {
    id: newId(),
    place,
    reason: "branch_transfer",
    reasonText: null,
    recipient: null,
    document: null,
    transfer,
    destination,
    movesStock: false,
    lines: lines.map(({ productId, productName, quantity }) => {
      const row = products.get(productId);
      if (!row) throw new Error("A product was not held");
      return copyOf(row, quantity, productName);
    }),
  });
  return toResponse(saved);
}

/** Locked, after their transfer. */
const standingGuidesOf = ({ tx, tenantId }: Write, transferId: string) =>
  tx
    .select()
    .from(despatchGuide)
    .where(
      and(
        eq(despatchGuide.tenantId, tenantId),
        eq(despatchGuide.transferId, transferId),
        inArray(despatchGuide.status, STANDING_STATUSES),
      ),
    )
    .for("no key update");

/** When its transfer is cancelled. One that SUNAT may have has to be voided there first. */
export async function cancelGuideOf(w: Write, transferId: string): Promise<void> {
  for (const guide of await standingGuidesOf(w, transferId)) {
    // The sending leaves it in these two only when SUNAT cannot have it.
    if (guide.status !== "pending" && guide.status !== "needs_fix") {
      fail(409, `SUNAT puede tener la guía ${guide.series}-${guide.number} de este traslado. Anúlala primero.`);
    }
    await w.tx
      .update(despatchGuide)
      .set({ status: "cancelled", sendNextAt: null })
      .where(and(eq(despatchGuide.tenantId, w.tenantId), eq(despatchGuide.id, guide.id)));
    await w.audit({
      action: "despatch_guide.cancelled",
      entity: "despatch_guide",
      entityId: guide.id,
      before: { status: guide.status },
      after: { document: `${guide.series}-${guide.number}`, status: "cancelled" },
    });
  }
}

export async function lastGuideOf(db: Pick<Database, "select">, tenantId: string, transferId: string) {
  const [guide] = await db
    .select({
      id: despatchGuide.id,
      series: despatchGuide.series,
      number: despatchGuide.number,
      status: despatchGuide.status,
    })
    .from(despatchGuide)
    .where(and(eq(despatchGuide.tenantId, tenantId), eq(despatchGuide.transferId, transferId)))
    .orderBy(desc(despatchGuide.issuedAt), desc(despatchGuide.id))
    .limit(1);
  return guide ?? null;
}

/** Locks the factura or boleta of the goods, so that several guides together never take more than it has. */
async function holdSalesDocument(w: Write, id: string, input: IssueDespatchGuideRequest) {
  const document = await lockBranchRow(w, salesDocument, id, "Comprobante no encontrado.");
  const name = await assertMayHaveGuide(w, document);
  if (document.branchId !== input.branchId) fail(409, `El comprobante ${name} es de otra sucursal.`);
  if (document.customerId && document.customerId !== input.recipientId) {
    fail(409, `El destinatario debe ser el cliente del comprobante ${name}.`);
  }
  return document;
}

/** Gives its name. */
async function assertMayHaveGuide(
  { tx, tenantId }: Pick<Write, "tx" | "tenantId">,
  document: SalesDocumentRow,
): Promise<string> {
  if (document.type !== "factura" && document.type !== "boleta") {
    fail(409, "Una guía solo puede llevar los productos de una factura o una boleta.");
  }
  const name = `${document.series}-${document.number}`;
  if (!stands(document.status)) fail(409, `El comprobante ${name} no es válido: no puede tener una guía.`);
  if (await hasOpenVoid(tx, tenantId, document.id)) fail(409, `El comprobante ${name} tiene una anulación en curso.`);
  return name;
}

/** The goods of a factura or a boleta that a new guide could take. */
export const getToSend = (
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  id: string,
): Promise<ToSendResponse> =>
  inSnapshot(db, async (tx) => {
    const [document] = await tx
      .select()
      .from(salesDocument)
      .where(
        and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.id, id), branches.where(salesDocument.branchId)),
      );
    if (!document) fail(404, "Comprobante no encontrado.");
    const w = { tx, tenantId };
    await assertMayHaveGuide(w, document);
    const { sold, leftOf, certainOf } = await whatIsUnsent(w, document);
    // A product may be in several lines.
    const lines = new Map<string, ToSendResponse["lines"][number]>();
    const otherGoods: string[] = [];
    for (const { line, quantity } of sold) {
      const { productId, code, description, unitName, unitSunatCode } = line;
      if (isServiceUnit(unitSunatCode)) continue;
      if (!productId) {
        if (!line.guideLineId && quantity.gt("0")) otherGoods.push(description);
        continue;
      }
      if (lines.has(productId)) continue;
      const left = leftOf(productId);
      if (!left?.gt("0")) continue;
      const certain = toQuantity(certainOf(productId));
      lines.set(productId, { productId, code, description, unitName, quantity: toQuantity(left), certain });
    }
    return { lines: [...lines.values()], otherGoods };
  });

/**
 * What is left to send of each product of a document. With its other guides there is no more than what was sold,
 * and none takes more than what its credit notes left. The notes do not say if what they credit had been sent, so
 * both limits are apart: otherwise, what was sent and returned would block the rest.
 */
async function whatIsUnsent(w: Pick<Write, "tx" | "tenantId">, document: SalesDocumentRow) {
  const { tx, tenantId } = w;
  const { left: sold } = await whatIsLeft(w, document);
  const sent = await tx
    .select({ productId: despatchGuideLine.productId, quantity: despatchGuideLine.quantity })
    .from(despatchGuideLine)
    .innerJoin(
      despatchGuide,
      and(eq(despatchGuide.tenantId, despatchGuideLine.tenantId), eq(despatchGuide.id, despatchGuideLine.guideId)),
    )
    .where(
      and(
        eq(despatchGuide.tenantId, tenantId),
        eq(despatchGuide.salesDocumentId, document.id),
        inArray(despatchGuide.status, STANDING_STATUSES),
      ),
    );
  const notSent = new Map<string, Decimal>();
  const notCredited = new Map<string, Decimal>();
  const neither = new Map<string, Decimal>();
  const add = (to: Map<string, Decimal>, productId: string | null, quantity: Decimal) => {
    if (productId) to.set(productId, (to.get(productId) ?? decimal("0")).plus(quantity));
  };
  for (const { line, quantity } of sold) {
    // What it invoices of a guide left with that guide.
    const mine = !line.guideLineId;
    add(notSent, line.productId, decimal(mine ? line.quantity : "0"));
    add(notCredited, line.productId, mine ? quantity : decimal("0"));
    add(neither, line.productId, mine ? quantity : decimal("0"));
  }
  const take = (from: Map<string, Decimal>, productId: string | null, quantity: string) =>
    add(from, productId, decimal(quantity).times("-1"));
  for (const { productId, quantity } of sent) {
    for (const left of [notSent, neither]) take(left, productId, quantity);
  }
  return {
    sold,
    /** Undefined if the document does not have it. */
    leftOf: (productId: string) => {
      const [unsent, uncredited] = [notSent.get(productId), notCredited.get(productId)];
      return unsent && uncredited && (unsent.lt(uncredited) ? unsent : uncredited);
    },
    /** As if nothing of what was credited had been sent. */
    certainOf: (productId: string) => {
      const left = neither.get(productId);
      return left?.gt("0") ? left : decimal("0");
    },
    take: (productId: string, quantity: string) => {
      for (const left of [notSent, notCredited]) take(left, productId, quantity);
    },
  };
}

/** Every product is in the document, and there is enough of it left to send. */
async function assertInDocument(
  w: Write,
  document: SalesDocumentRow,
  lines: Pick<DespatchGuideLineRow, "productId" | "description" | "quantity">[],
) {
  const { leftOf, take } = await whatIsUnsent(w, document);
  const name = `${document.series}-${document.number}`;
  for (const { productId, description, quantity } of lines) {
    if (!productId) continue;
    const before = leftOf(productId);
    if (!before) fail(409, `"${description}" no está en el comprobante ${name}.`);
    if (before.lt(quantity)) {
      fail(409, `Del comprobante ${name} quedan ${before.toFixed()} de "${description}" por enviar.`);
    }
    take(productId, quantity);
  }
}

const related = ({ id, type, series, number }: Pick<SalesDocumentRow, "id" | "type" | "series" | "number">) => {
  if (type !== "factura" && type !== "boleta") throw new Error("A guide of something that is not a sale");
  return { id, type, series, number };
};

/** Once it has a number it must be possible to send it, so what SUNAT would refuse stops here. */
function assertSunatTakesIt(saved: SavedGuide) {
  try {
    parseRequest(guideRequestSchema, toGuideRequest(saved));
  } catch (error) {
    if (!(error instanceof InvalidRequestError)) throw error;
    const paths = error.issues.map((issue) => issue.path);
    // Only the paths: the messages could carry someone's data.
    console.error(`Guide refused before issuing: ${paths.join(", ")}`);
    if (paths[0]?.startsWith("recipient")) {
      fail(409, "SUNAT no aceptaría los datos de este destinatario. Revisa su documento y su nombre.");
    }
    fail(409, "SUNAT no aceptaría esta guía. Revisa sus líneas, el transporte y los datos de tu empresa.");
  }
}

/** What the sending needs, only from what was saved: never from the products, customers or company of today. */
export function toGuideRequest({
  guide,
  lines,
  salesDocument: document,
}: Pick<SavedGuide, "guide" | "lines" | "salesDocument">): GuideRequestInput {
  const { transport, transportDate } = guide;
  return {
    issuer: {
      ruc: guide.issuerRuc,
      legalName: guide.issuerName,
      tradeName: null,
      address: guide.issuerAddress,
      ubigeo: guide.issuerUbigeo,
      establishmentCode: guide.establishmentCode,
    },
    series: guide.series,
    number: guide.number,
    issueDate: guide.issueDate,
    // Lima is always UTC-5: see `toLimaDateString`.
    issueTime: new Date(guide.issuedAt.getTime() - 5 * 3_600_000).toISOString().slice(11, 19),
    recipient: {
      idType: guide.recipientDocType,
      idNumber: guide.recipientDocNumber,
      name: guide.recipientName,
      address: null,
    },
    reason: guide.reason === "other" ? { kind: "other", description: guide.reasonText ?? "" } : { kind: guide.reason },
    transport:
      transport.kind === "public"
        ? { ...transport, handoverDate: transportDate }
        : { ...transport, startDate: transportDate },
    grossWeight: { value: guide.grossWeight, unit: guide.weightUnit },
    packages: guide.packages,
    origin: {
      ubigeo: guide.originUbigeo,
      address: guide.originAddress,
      establishmentCode: guide.establishmentCode,
    },
    destination: {
      ubigeo: guide.destinationUbigeo,
      address: guide.destinationAddress,
      establishmentCode: guide.destinationEstablishmentCode,
    },
    lines: lines.map((line) => ({
      code: line.code,
      // Nobody checks yet that it is in Catalog 25, and a wrong one uses up the number (R9). Saved, not sent.
      sunatCode: null,
      description: line.description,
      unit: line.unitSunatCode,
      quantity: line.quantity,
    })),
    relatedDocuments: document ? [{ type: document.type, series: document.series, number: document.number }] : [],
    note: guide.note,
  };
}

/** What the list and the guide share. */
function toSummary(
  guide: DespatchGuideRow,
  document: RelatedDocument,
  transfer: RelatedTransfer,
): DespatchGuideSummary {
  const { id, branchId, series, number, status, issueDate, transportDate } = guide;
  return {
    id,
    branchId,
    series,
    number,
    status,
    issuedAt: guide.issuedAt.toISOString(),
    issueDate,
    recipient: {
      id: guide.recipientId,
      docType: guide.recipientDocType,
      docNumber: guide.recipientDocNumber,
      name: guide.recipientName,
    },
    reason: { kind: guide.reason, description: guide.reasonText },
    salesDocument: document,
    transfer,
    transportDate,
  };
}

function toResponse({ guide, lines, salesDocument: document, transfer, invoiced }: SavedGuide): DespatchGuide {
  return {
    ...toSummary(guide, document, transfer),
    issuer: {
      ruc: guide.issuerRuc,
      name: guide.issuerName,
      address: guide.issuerAddress,
      ubigeo: guide.issuerUbigeo,
      establishmentCode: guide.establishmentCode,
    },
    transport: guide.transport,
    grossWeight: { value: guide.grossWeight, unit: guide.weightUnit },
    packages: guide.packages,
    origin: { ubigeo: guide.originUbigeo, address: guide.originAddress },
    destination: {
      ubigeo: guide.destinationUbigeo,
      address: guide.destinationAddress,
      establishmentCode: guide.destinationEstablishmentCode,
    },
    note: guide.note,
    movesStock: guide.movesStock,
    lines: lines.map(({ id, tenantId: _t, guideId: _g, createdAt: _c, updatedAt: _u, ...line }) => ({
      ...line,
      toInvoice: canBeInvoiced(guide) ? toQuantity(decimal(line.quantity).minus(invoiced.get(id) ?? "0")) : null,
    })),
  };
}

const withDocument = and(
  eq(salesDocument.tenantId, despatchGuide.tenantId),
  eq(salesDocument.id, despatchGuide.salesDocumentId),
);

const withTransfer = and(
  eq(stockTransfer.tenantId, despatchGuide.tenantId),
  eq(stockTransfer.id, despatchGuide.transferId),
);
const transferFields = { id: stockTransfer.id, number: stockTransfer.number };

/** All the rows of a guide, or 404. Queues pass `systemBranches()`. */
export async function readDespatchGuide(
  db: Pick<Database, "select">,
  tenantId: string,
  branches: BranchAccess,
  id: string,
): Promise<SavedGuide> {
  const [found] = await db
    .select({ guide: despatchGuide, document: salesDocument, transfer: transferFields })
    .from(despatchGuide)
    .leftJoin(salesDocument, withDocument)
    .leftJoin(stockTransfer, withTransfer)
    .where(and(eq(despatchGuide.tenantId, tenantId), eq(despatchGuide.id, id), branches.where(despatchGuide.branchId)));
  if (!found) fail(404, GUIDE_NOT_FOUND);
  const lines = await db
    .select()
    .from(despatchGuideLine)
    .where(and(eq(despatchGuideLine.tenantId, tenantId), eq(despatchGuideLine.guideId, id)))
    .orderBy(asc(despatchGuideLine.position));
  const ids = canBeInvoiced(found.guide) ? lines.map((line) => line.id) : [];
  const invoiced = await invoicedOf(db, tenantId, ids);
  return { ...found, lines, salesDocument: found.document && related(found.document), invoiced };
}

export const getDespatchGuide = async (db: Database, tenantId: string, branches: BranchAccess, id: string) =>
  toResponse(await inSnapshot(db, (tx) => readDespatchGuide(tx, tenantId, branches, id)));

/** The newest first. */
export async function listDespatchGuides(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { page, pageSize, ...query }: DespatchGuideListQuery,
): Promise<DespatchGuidesResponse> {
  const [series, number] = query.number?.split("-") ?? [];
  const where = and(
    eq(despatchGuide.tenantId, tenantId),
    branches.where(despatchGuide.branchId, query.branchId),
    query.status ? eq(despatchGuide.status, query.status) : undefined,
    query.recipientId ? eq(despatchGuide.recipientId, query.recipientId) : undefined,
    query.salesDocumentId ? eq(despatchGuide.salesDocumentId, query.salesDocumentId) : undefined,
    query.transferId ? eq(despatchGuide.transferId, query.transferId) : undefined,
    series ? eq(despatchGuide.series, series) : undefined,
    number ? eq(despatchGuide.number, Number(number)) : undefined,
    query.from ? gte(despatchGuide.issueDate, query.from) : undefined,
    query.to ? lte(despatchGuide.issueDate, query.to) : undefined,
    matchesDocument(query.q, "T", {
      series: despatchGuide.series,
      number: despatchGuide.number,
      name: despatchGuide.recipientName,
      docNumber: despatchGuide.recipientDocNumber,
      searchText: party.searchText,
    }),
  );
  const ofRecipient = and(eq(party.tenantId, despatchGuide.tenantId), eq(party.id, despatchGuide.recipientId));
  const [[count], rows] = await Promise.all([
    db.select({ total: sql<number>`count(*)::int` }).from(despatchGuide).leftJoin(party, ofRecipient).where(where),
    db
      .select({ guide: despatchGuide, document: salesDocument, transfer: transferFields })
      .from(despatchGuide)
      .leftJoin(salesDocument, withDocument)
      .leftJoin(stockTransfer, withTransfer)
      .leftJoin(party, ofRecipient)
      .where(where)
      .orderBy(desc(despatchGuide.issuedAt), desc(despatchGuide.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return {
    page,
    pageSize,
    total: count?.total ?? 0,
    guides: rows.map((row) => toSummary(row.guide, row.document && related(row.document), row.transfer)),
  };
}
