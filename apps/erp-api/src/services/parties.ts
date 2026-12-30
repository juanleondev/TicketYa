import type { CustomerNameAnswer, CustomerNameRequest } from "@ticketya/contracts";
import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { decimal } from "@ticketya/erp-db/decimal";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DocumentLookup } from "../lib/document-lookup";
import { fail, isUniqueViolation } from "../lib/errors";
import { isReferenced } from "../lib/references";
import type { Role } from "../lib/session";
import { lockRow } from "../lib/transaction";
import type { Write } from "../lib/write";
import type {
  CreatePartyRequest,
  LookupPartyRequest,
  LookupPartyResponse,
  Party,
  PartyAddress,
  PartyAddressRequest,
  PartyResponse,
  SearchPartiesRequest,
  SearchPartiesResponse,
  UpdatePartyAddressRequest,
  UpdatePartyRequest,
} from "../schemas/parties";
import { inDraft } from "./purchase-drafts";

const { party, partyAddress, product, purchase } = schema;
type PartyRow = typeof party.$inferSelect;

/** Tables that point to a party without being an operation with it. A registered purchase also has a debt. */
const NOT_OPERATIONS = [partyAddress, product, purchase];

const NOT_FOUND = "No encontramos este cliente o proveedor.";
const ADDRESS_NOT_FOUND = "No encontramos esta dirección.";

function toParty(row: PartyRow): Party {
  const { tenantId: _t, searchText: _s, createdAt: _c, updatedAt: _u, deletedBy: _d, ...rest } = row;
  return {
    ...rest,
    taxCheckedAt: row.taxCheckedAt?.toISOString() ?? null,
    deletedAt: row.deletedAt?.toISOString() ?? null,
  };
}

function toAddress({ id, label, address, ubigeo, reference }: typeof partyAddress.$inferSelect): PartyAddress {
  return { id, label, address, ubigeo, reference };
}

/** Lower case, without accents. "S.A.C." and "SAC" are the same word. */
export function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\p{Diacritic}.'’]/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const searchTextOf = (row: Pick<PartyRow, "docNumber" | "name" | "tradeName">) =>
  normalize([row.docNumber, row.name, row.tradeName ?? ""].join(" "));

const NO_CREDIT = { paymentTermDays: 0, creditLimit: "0" };

/** Only the owner and the accountant decide how much credit a customer gets. */
function checkCredit(
  roles: readonly Role[],
  before: Pick<PartyRow, "paymentTermDays" | "creditLimit">,
  after: PartyRow,
) {
  const same =
    before.paymentTermDays === after.paymentTermDays && decimal(before.creditLimit).eq(decimal(after.creditLimit));
  if (!same && !roles.some((role) => role === "owner" || role === "accountant")) {
    fail(403, "No tienes permiso para cambiar el crédito de un cliente.");
  }
}

function checkSupplier({ isSupplier, docType }: Pick<PartyRow, "isSupplier" | "docType">) {
  if (isSupplier && docType !== "ruc") fail(400, "Un proveedor necesita RUC.");
}

function rejectDuplicate(error: unknown): never {
  if (isUniqueViolation(error, "party_document_idx")) fail(409, "Ya tienes un cliente o proveedor con este documento.");
  throw error;
}

const toDate = (value: string | null | undefined) => (value ? new Date(value) : value === null ? null : undefined);

export async function searchParties(
  db: Database,
  tenantId: string,
  { q, role, page, pageSize }: SearchPartiesRequest,
): Promise<SearchPartiesResponse> {
  const words = normalize(q ?? "")
    .split(" ")
    .filter(Boolean);
  const where = and(
    eq(party.tenantId, tenantId),
    isNull(party.deletedAt),
    role === "customer" ? eq(party.isCustomer, true) : undefined,
    role === "supplier" ? eq(party.isSupplier, true) : undefined,
    // `strpos`, not `like`: nothing to escape.
    ...words.map((word) => sql`strpos(${party.searchText}, ${word}) > 0`),
  );
  const [total, rows] = await Promise.all([
    db.$count(party, where),
    db
      .select()
      .from(party)
      .where(where)
      .orderBy(sql`${party.name} collate "es-x-icu"`, asc(party.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { page, pageSize, total, parties: rows.map(toParty) };
}

async function listAddresses(db: Pick<Database, "select">, tenantId: string, partyId: string) {
  const rows = await db
    .select()
    .from(partyAddress)
    .where(and(eq(partyAddress.tenantId, tenantId), eq(partyAddress.partyId, partyId), isNull(partyAddress.deletedAt)))
    .orderBy(asc(partyAddress.id));
  return rows.map(toAddress);
}

/** Also finds deleted ones: documents keep pointing to them. */
export async function getParty(db: Database, tenantId: string, id: string): Promise<PartyResponse["party"]> {
  const [row] = await db
    .select()
    .from(party)
    .where(and(eq(party.tenantId, tenantId), eq(party.id, id)));
  if (!row) fail(404, NOT_FOUND);
  return { ...toParty(row), addresses: await listAddresses(db, tenantId, id) };
}

export async function createParty(
  { tx, tenantId, audit }: Write,
  roles: readonly Role[],
  input: CreatePartyRequest,
): Promise<PartyResponse["party"]> {
  const values = { ...input, isCustomer: input.isCustomer ?? false, isSupplier: input.isSupplier ?? false };
  checkSupplier(values);
  const [row] = await tx
    .insert(party)
    .values({
      ...values,
      tenantId,
      taxCheckedAt: toDate(input.taxCheckedAt),
      searchText: searchTextOf({ ...input, tradeName: input.tradeName ?? null }),
    })
    .returning()
    .catch(rejectDuplicate);
  if (!row) throw new Error("The party was not inserted");
  checkCredit(roles, NO_CREDIT, row);
  await audit({ action: "party.created", entity: "party", entityId: row.id, after: row });
  return { ...toParty(row), addresses: [] };
}

export async function updateParty(
  { tx, tenantId, audit }: Write,
  roles: readonly Role[],
  id: string,
  { document, taxCheckedAt, ...changes }: UpdatePartyRequest,
): Promise<PartyResponse["party"]> {
  const before = await lockRow(tx, party, tenantId, id, NOT_FOUND);
  const newDocument =
    document && (document.docType !== before.docType || document.docNumber !== before.docNumber) ? document : undefined;
  if (newDocument && (await isReferenced(tx, party, tenantId, id, { except: NOT_OPERATIONS }))) {
    fail(409, "No puedes cambiar el documento porque ya tiene operaciones. Registra uno nuevo.");
  }
  const next = {
    ...before,
    // What SUNAT said about the previous number, and the credit it was given, are not of the new one.
    ...(newDocument && { ...newDocument, ...NO_CREDIT, taxStatus: null, taxCondition: null, taxCheckedAt: null }),
    ...Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined)),
    ...(taxCheckedAt !== undefined && { taxCheckedAt: toDate(taxCheckedAt) }),
  } as PartyRow;
  if (!next.isCustomer && !next.isSupplier) fail(400, "Debe ser cliente, proveedor o ambos.");
  checkSupplier(next);
  if (before.isSupplier && !next.isSupplier && (await suppliesProducts(tx, tenantId, id))) {
    fail(409, "Es el proveedor habitual de uno o más productos: no puedes quitarlo de proveedores.");
  }
  checkCredit(roles, before, next);
  if (newDocument) checkCredit(roles, NO_CREDIT, next);
  const { id: _id, createdAt: _c, updatedAt: _u, ...values } = next;
  const [after] = await tx
    .update(party)
    .set({ ...values, searchText: searchTextOf(next) })
    .where(and(eq(party.tenantId, tenantId), eq(party.id, id)))
    .returning()
    .catch(rejectDuplicate);
  if (!after) throw new Error("The party was not updated");
  await audit({ action: "party.updated", entity: "party", entityId: id, before, after });
  return { ...toParty(after), addresses: await listAddresses(tx, tenantId, id) };
}

const suppliesProducts = async (tx: Transaction, tenantId: string, id: string) =>
  (await tx.$count(
    product,
    and(eq(product.tenantId, tenantId), eq(product.supplierId, id), isNull(product.deletedAt)),
  )) > 0;

export async function deleteParty({ tx, tenantId, userId, audit }: Write, id: string): Promise<void> {
  const before = await lockRow(tx, party, tenantId, id, NOT_FOUND);
  if (await isReferenced(tx, party, tenantId, id, { except: NOT_OPERATIONS })) {
    fail(409, "No puedes eliminarlo porque ya tiene operaciones registradas.");
  }
  if (await suppliesProducts(tx, tenantId, id)) {
    fail(409, "No puedes eliminarlo porque es el proveedor habitual de uno o más productos.");
  }
  if (await inDraft(tx, tenantId, eq(purchase.supplierId, id))) {
    fail(409, "No puedes eliminarlo porque está en un borrador de compra.");
  }
  const [after] = await tx
    .update(party)
    .set({ deletedAt: new Date(), deletedBy: userId })
    .where(and(eq(party.tenantId, tenantId), eq(party.id, id)))
    .returning();
  await audit({ action: "party.deleted", entity: "party", entityId: id, before, after });
}

export async function createAddress(
  { tx, tenantId, audit }: Write,
  partyId: string,
  input: PartyAddressRequest,
): Promise<PartyAddress> {
  await lockRow(tx, party, tenantId, partyId, NOT_FOUND);
  const [row] = await tx
    .insert(partyAddress)
    .values({ ...input, tenantId, partyId })
    .returning();
  if (!row) throw new Error("The address was not inserted");
  await audit({ action: "party_address.created", entity: "party_address", entityId: row.id, after: row });
  return toAddress(row);
}

/** Locks the address of a party that is not deleted. */
async function lockAddress({ tx, tenantId }: Write, partyId: string, id: string) {
  await lockRow(tx, party, tenantId, partyId, NOT_FOUND);
  const row = await lockRow(tx, partyAddress, tenantId, id, ADDRESS_NOT_FOUND);
  return row.partyId === partyId ? row : fail(404, ADDRESS_NOT_FOUND);
}

export async function updateAddress(w: Write, partyId: string, id: string, input: UpdatePartyAddressRequest) {
  const before = await lockAddress(w, partyId, id);
  const [after] = await w.tx.update(partyAddress).set(input).where(eq(partyAddress.id, id)).returning();
  if (!after) throw new Error("The address was not updated");
  await w.audit({ action: "party_address.updated", entity: "party_address", entityId: id, before, after });
  return toAddress(after);
}

export async function deleteAddress(w: Write, partyId: string, id: string): Promise<void> {
  const before = await lockAddress(w, partyId, id);
  const [after] = await w.tx
    .update(partyAddress)
    .set({ deletedAt: new Date(), deletedBy: w.userId })
    .where(eq(partyAddress.id, id))
    .returning();
  await w.audit({ action: "party_address.deleted", entity: "party_address", entityId: id, before, after });
}

/** What is known about a document: first our own data, which costs nothing, then the service. */
export async function lookupParty(
  db: Database,
  tenantId: string,
  document: LookupPartyRequest,
  lookup: DocumentLookup | null,
): Promise<LookupPartyResponse> {
  const [row] = await db
    .select()
    .from(party)
    .where(
      and(
        eq(party.tenantId, tenantId),
        eq(party.docType, document.docType),
        eq(party.docNumber, document.docNumber),
        isNull(party.deletedAt),
      ),
    );
  if (row) return { status: "registered", party: toParty(row) };
  if (!lookup) return { status: "unavailable" };
  try {
    const data = await lookup(document);
    return data ? { status: "found", data } : { status: "not_found" };
  } catch (error) {
    // Only the kind of failure: a parsing error would print the person's data.
    const reason =
      error instanceof Error && error.message.startsWith("status ") ? error.message : (error as Error).name;
    console.error(`Document lookup failed: ${reason}`);
    return { status: "unavailable" };
  }
}

/** The same, for a register of TicketYa: only the name. */
export async function findCustomerName(
  db: Database,
  { tenantId, docType, docNumber }: CustomerNameRequest,
  lookup: DocumentLookup | null,
): Promise<CustomerNameAnswer> {
  const answer = await lookupParty(db, tenantId, { docType, docNumber }, lookup);
  if (answer.status === "not_found" || answer.status === "unavailable") return { status: answer.status };
  const { name } = answer.status === "registered" ? answer.party : answer.data;
  // A sale takes no more.
  return { status: "found", name: name.slice(0, 200) };
}
