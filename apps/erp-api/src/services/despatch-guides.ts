import { type Database, newId, schema } from "@ticketya/erp-db";
import { type Decimal, decimal, toQuantity } from "@ticketya/erp-db/decimal";
import type { Role } from "@ticketya/erp-db/roles";
import { isValidRuc, toLimaDateString } from "@ticketya/shared";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { type GuideRequestInput, guideRequestSchema } from "../einvoicing/guide";
import { InvalidRequestError, parseRequest } from "../einvoicing/provider";
import { type BranchAccess, lockBranchRow } from "../lib/branch-access";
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
} from "../schemas/despatch-guides";
import { isServiceUnit, SUNAT_UNITS } from "../schemas/product-catalogs";
import { holdActiveBranch } from "./branches";
import { whatIsLeft } from "./credit-notes";
import { takeNumber } from "./document-series";
import { holdProducts } from "./products";
import { defaultWarehouse, holdCustomer, issuerCopies, type SalesDocumentRow } from "./sales-documents";
import { moveStock } from "./stock";

const { company, despatchGuide, despatchGuideLine, party, salesDocument } = schema;
export type DespatchGuideRow = typeof despatchGuide.$inferSelect;
export type DespatchGuideLineRow = typeof despatchGuideLine.$inferSelect;
type RelatedDocument = DespatchGuide["salesDocument"];
/** Everything saved of a guide, its lines in order. */
export interface SavedGuide {
  guide: DespatchGuideRow;
  lines: DespatchGuideLineRow[];
  salesDocument: RelatedDocument;
}

/** Longest code SUNAT accepts in a line. */
const MAX_CODE_LENGTH = 30;
/** Neither refused nor given up: what they say still counts. */
const STANDING_STATUSES = [...schema.UNRESOLVED_STATUSES, "accepted"] as const;
const stands = (status: DespatchGuideRow["status"]) => STANDING_STATUSES.some((standing) => standing === status);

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
  const { tx, tenantId, userId } = w;
  const { branchId, reason, transport } = input;
  // Before anything else, so that nobody learns from the errors what another branch has.
  w.branches.assertCanWrite(branchId);

  // Without a sale behind it, it takes goods out like an adjustment does.
  if (reason.kind === "other" && reason.movesStock && !roles.some((role) => role === "owner" || role === "warehouse")) {
    fail(403, "Solo el almacén puede sacar productos sin una venta.");
  }
  if (transport.kind === "public" && !isValidRuc(transport.carrier.ruc)) {
    fail(409, "El RUC del transportista no existe. Revísalo.");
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

  // After waiting for the others: at midnight the day may have changed.
  const issuedAt = new Date();
  const issueDate = toLimaDateString(issuedAt);
  if (input.transportDate < issueDate) fail(409, "La fecha del traslado no puede ser anterior a hoy.");

  const copies = input.lines.map(({ productId, description, unit = "NIU", quantity }) => {
    const row = productId ? products.get(productId) : undefined;
    if (productId && !row) throw new Error("A product was not held");
    if (row && isServiceUnit(row.unit.sunatCode)) {
      fail(409, `"${row.name}" es un servicio: no va en una guía.`);
    }
    return {
      productId: row?.id ?? null,
      code: row ? (row.sku && row.sku.length <= MAX_CODE_LENGTH ? row.sku : String(row.code).padStart(6, "0")) : null,
      sunatCode: row?.sunatCode ?? null,
      description: description ?? row?.name ?? "",
      unitName: row?.unit.name ?? SUNAT_UNITS[unit],
      unitSunatCode: row?.unit.sunatCode ?? unit,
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

  const { ruc, seriesId, series, number } = await takeNumber(w, branchId, "despatch_guide");
  // `takeNumber` holds the company, so this is still the one of that RUC.
  const [issuer] = await tx.select().from(company).where(eq(company.tenantId, tenantId));
  if (!issuer) throw new Error("The company is missing");
  if (reason.kind === "sale" && recipient.docType === "ruc" && recipient.docNumber === ruc) {
    fail(409, "El destinatario de una venta no puede ser tu propia empresa.");
  }
  if (transport.kind === "public" && transport.carrier.ruc === ruc) {
    fail(409, "El transportista no puede ser tu propia empresa. Elige transporte privado.");
  }
  const from = issuerCopies(issuer, place);
  if (!from.issuerAddress || !from.issuerUbigeo) {
    // `issuerCopies` took them from the company.
    if (from.issuerAddress !== place.address && from.issuerAddress === issuer.address) {
      fail(409, "Falta el ubigeo de tu empresa. Complétalo primero en sus datos.");
    }
    fail(409, `Falta la dirección o el ubigeo de la sucursal "${place.name}". Complétalos primero.`);
  }

  const [guide] = await tx
    .insert(despatchGuide)
    .values({
      id,
      tenantId,
      branchId,
      seriesId,
      series,
      number,
      issuedAt,
      issueDate,
      issuedBy: userId,
      issuerRuc: ruc,
      ...from,
      reason: reason.kind,
      reasonText: reason.kind === "other" ? reason.description : null,
      recipientId: recipient.id,
      recipientDocType: recipient.docType,
      recipientDocNumber: recipient.docNumber,
      recipientName: recipient.name,
      salesDocumentId: document?.id,
      transportDate: input.transportDate,
      transport,
      grossWeight: input.grossWeight.value,
      weightUnit: input.grossWeight.unit,
      packages: input.packages,
      originAddress: from.issuerAddress,
      originUbigeo: from.issuerUbigeo,
      destinationAddress: input.destination.address,
      destinationUbigeo: input.destination.ubigeo,
      note: input.note,
      movesStock,
    })
    .returning();
  if (!guide) throw new Error("The guide was not inserted");
  const lines = await tx
    .insert(despatchGuideLine)
    .values(copies.map((line, index) => ({ ...line, tenantId, guideId: id, position: index + 1 })))
    .returning();
  lines.sort((a, b) => a.position - b.position);

  const saved = { guide, lines, salesDocument: document && related(document) };
  assertSunatTakesIt(saved);
  await w.audit({
    action: "despatch_guide.created",
    entity: "despatch_guide",
    entityId: id,
    after: { ...guide, document: document && `${document.series}-${document.number}` },
  });
  return { guide: toResponse(saved), shortages };
}

/** Locks the factura or boleta of the goods, so that several guides together never take more than it has. */
async function holdSalesDocument(w: Write, id: string, input: IssueDespatchGuideRequest) {
  const document = await lockBranchRow(w, salesDocument, id, "Comprobante no encontrado.");
  if (document.type !== "factura" && document.type !== "boleta") {
    fail(409, "Una guía solo puede llevar los productos de una factura o una boleta.");
  }
  const name = `${document.series}-${document.number}`;
  if (!stands(document.status)) fail(409, `El comprobante ${name} no es válido: no puede tener una guía.`);
  if (document.branchId !== input.branchId) fail(409, `El comprobante ${name} es de otra sucursal.`);
  if (document.customerId && document.customerId !== input.recipientId) {
    fail(409, `El destinatario debe ser el cliente del comprobante ${name}.`);
  }
  return document;
}

/**
 * Every product is in the document. With its other guides there is no more than what was sold, and none takes
 * more than what its credit notes left. The notes do not say if what they credit had been sent, so both limits
 * are apart: otherwise, what was sent and returned would block the rest.
 */
async function assertInDocument(
  w: Write,
  document: SalesDocumentRow,
  lines: Pick<DespatchGuideLineRow, "productId" | "description" | "quantity">[],
) {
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
  const add = (to: Map<string, Decimal>, productId: string | null, quantity: Decimal) => {
    if (productId) to.set(productId, (to.get(productId) ?? decimal("0")).plus(quantity));
  };
  for (const { line, quantity } of sold) {
    add(notSent, line.productId, decimal(line.quantity));
    add(notCredited, line.productId, quantity);
  }
  for (const { productId, quantity } of sent) add(notSent, productId, decimal(quantity).times("-1"));
  const name = `${document.series}-${document.number}`;
  for (const { productId, description, quantity } of lines) {
    if (!productId) continue;
    const [unsent, uncredited] = [notSent.get(productId), notCredited.get(productId)];
    if (!unsent || !uncredited) fail(409, `"${description}" no está en el comprobante ${name}.`);
    const before = unsent.lt(uncredited) ? unsent : uncredited;
    if (before.lt(quantity)) {
      fail(409, `Del comprobante ${name} quedan ${before.toFixed()} de "${description}" por enviar.`);
    }
    for (const left of [notSent, notCredited]) add(left, productId, decimal(quantity).times("-1"));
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
export function toGuideRequest({ guide, lines, salesDocument: document }: SavedGuide): GuideRequestInput {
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
    reason: guide.reason === "other" ? { kind: "other", description: guide.reasonText ?? "" } : { kind: "sale" },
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
    destination: { ubigeo: guide.destinationUbigeo, address: guide.destinationAddress, establishmentCode: null },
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
function toSummary(guide: DespatchGuideRow, document: RelatedDocument): DespatchGuideSummary {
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
    transportDate,
  };
}

function toResponse({ guide, lines, salesDocument: document }: SavedGuide): DespatchGuide {
  return {
    ...toSummary(guide, document),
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
    destination: { ubigeo: guide.destinationUbigeo, address: guide.destinationAddress },
    note: guide.note,
    movesStock: guide.movesStock,
    lines: lines.map(({ id: _i, tenantId: _t, guideId: _g, createdAt: _c, updatedAt: _u, ...line }) => line),
  };
}

const withDocument = and(
  eq(salesDocument.tenantId, despatchGuide.tenantId),
  eq(salesDocument.id, despatchGuide.salesDocumentId),
);

/** All the rows of a guide, or 404. Queues pass `systemBranches()`. */
export async function readDespatchGuide(
  db: Pick<Database, "select">,
  tenantId: string,
  branches: BranchAccess,
  id: string,
): Promise<SavedGuide> {
  const [found] = await db
    .select({ guide: despatchGuide, document: salesDocument })
    .from(despatchGuide)
    .leftJoin(salesDocument, withDocument)
    .where(and(eq(despatchGuide.tenantId, tenantId), eq(despatchGuide.id, id), branches.where(despatchGuide.branchId)));
  if (!found) fail(404, "Guía no encontrada.");
  const lines = await db
    .select()
    .from(despatchGuideLine)
    .where(and(eq(despatchGuideLine.tenantId, tenantId), eq(despatchGuideLine.guideId, id)))
    .orderBy(asc(despatchGuideLine.position));
  return { guide: found.guide, lines, salesDocument: found.document && related(found.document) };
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
    series ? eq(despatchGuide.series, series) : undefined,
    number ? eq(despatchGuide.number, Number(number)) : undefined,
    query.from ? gte(despatchGuide.issueDate, query.from) : undefined,
    query.to ? lte(despatchGuide.issueDate, query.to) : undefined,
  );
  const [[count], rows] = await Promise.all([
    db.select({ total: sql<number>`count(*)::int` }).from(despatchGuide).where(where),
    db
      .select({ guide: despatchGuide, document: salesDocument })
      .from(despatchGuide)
      .leftJoin(salesDocument, withDocument)
      .where(where)
      .orderBy(desc(despatchGuide.issuedAt), desc(despatchGuide.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return {
    page,
    pageSize,
    total: count?.total ?? 0,
    guides: rows.map((row) => toSummary(row.guide, row.document && related(row.document))),
  };
}
