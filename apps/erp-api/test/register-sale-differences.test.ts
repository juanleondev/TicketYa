import type { ErpSaleCheck, SaleIssuedV1 } from "@ticketya/contracts";
import { schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { and, eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import { BranchAccess, systemBranches } from "../src/lib/branch-access";
import type { RegisterSaleDifferencesQuery } from "../src/schemas/register-sales";
import { findDifferences } from "../src/services/register-sale-differences";
import { issueRequestedDocuments } from "../src/services/register-sale-documents";
import { env, useDb } from "./helpers";
import { type NoteMessage, setUpSales } from "./register-sale-data";

const { registerSale, salesDocument } = schema;
const db = useDb();
afterEach(() => void vi.restoreAllMocks());

const HOUR = 3_600_000;
const boleta: Partial<SaleIssuedV1> = { requestedDocument: "boleta" };

async function setUp() {
  const base = await setUpSales(db);
  const { tenantId, receive, voidOf } = base;
  let checks: ErpSaleCheck[] = [];
  /** What TicketYa has of a sale. */
  const inRegisters = ({ data }: NoteMessage, more: Partial<ErpSaleCheck> = {}) => {
    const { saleNoteId, series, number, store, issuedAt, total, requestedDocument } = data as SaleIssuedV1;
    const receivedAt = issuedAt;
    const sale = { saleNoteId, series, number, store, issuedAt, receivedAt, total, requestedDocument };
    checks.push({ ...sale, delivery: "confirmed", void: null, ...more });
  };
  const listSales = vi.fn(async () => ({ sales: checks, next: null as string | null }));
  /** Two hours from now, unless told: what is recent is not a difference yet. */
  const find = (query: RegisterSaleDifferencesQuery = {}, branches = systemBranches(), later = 2 * HOUR) =>
    findDifferences(
      db,
      { ...env, TICKETYA: { ...env.TICKETYA, listSales } },
      tenantId,
      branches,
      query,
      Date.now() + later,
    );
  const receiveBoth = async (message: NoteMessage, more: Partial<ErpSaleCheck> = {}) => {
    await receive(message);
    inRegisters(message, more);
    return message;
  };
  const kinds = async (...args: Parameters<typeof find>) =>
    (await find(...args)).differences.map(({ kind, saleNoteId }) => [kind, saleNoteId]);
  const reset = () => {
    checks = [];
  };
  const setSale = (message: NoteMessage, change: Partial<typeof registerSale.$inferInsert>) =>
    db
      .update(registerSale)
      .set(change)
      .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.saleNoteId, message.data.saleNoteId)));
  const now = () => ({ issuedAt: new Date().toISOString() });
  const isVoid = () => ({ void: { at: new Date().toISOString(), delivery: "confirmed" as const } });
  return { ...base, inRegisters, receiveBoth, find, kinds, reset, setSale, now, isVoid, voidOf, listSales };
}

it("says nothing of the sales that are the same, and adds them up by day", async () => {
  const { tenantId, drill, sale, receiveBoth, voidOf, receive, find, now, isVoid } = await setUp();
  const line = [{ productId: drill, quantity: 1, unitPrice: 1050 }];
  await receiveBoth(sale(line, now()));
  await receiveBoth(sale(line, { ...now(), ...boleta }));
  await issueRequestedDocuments(db, { tenantId });
  const gone = await receiveBoth(sale(line, now()), isVoid());
  await receive(voidOf(gone));
  const { days, differences } = await find();
  expect(differences).toEqual([]);
  expect(days).toMatchObject([
    { registers: { sales: 2, total: "21.00" }, erp: { sales: 2, total: "21.00" }, differences: 0 },
  ]);
});

it("finds what did not arrive and why, but not what is on its way", async () => {
  const { sale, inRegisters, kinds, find, now, voidOf, receive } = await setUp();
  const [lost, waiting, only] = [1, 2, 3].map((quantity) => sale([{ quantity, unitPrice: 1000 }], now())) as [
    NoteMessage,
    NoteMessage,
    NoteMessage,
  ];
  inRegisters(lost);
  inRegisters(waiting, { delivery: "review" });
  inRegisters(only, { delivery: "pending" });
  // Its void came first.
  await receive(voidOf(only));
  const { differences, days } = await find();
  expect(differences.map(({ kind, delivery }) => [kind, delivery]).sort()).toEqual([
    ["not_arrived", "confirmed"],
    ["not_arrived", "pending"],
    ["not_arrived", "review"],
  ]);
  expect(differences.find(({ saleNoteId }) => saleNoteId === lost.data.saleNoteId)).toMatchObject({
    ...{ registerSaleId: null, registerTotal: "10.00", erpTotal: null, series: lost.data.series },
    store: { id: "store-centro" },
  });
  expect(days).toMatchObject([{ registers: { sales: 3 }, erp: { sales: 0, total: "0.00" }, differences: 3 }]);
  expect(await kinds({}, systemBranches(), 0)).toEqual([]);
});

it("does not ask for one that was void before it left", async () => {
  const { sale, inRegisters, kinds, now, isVoid } = await setUp();
  inRegisters(sale([{ quantity: 1, unitPrice: 1000 }], now()), { delivery: "pending", ...isVoid() });
  expect(await kinds()).toEqual([]);
});

it("finds those void on only one side, another total, and those that only the ERP has", async () => {
  const { sale, receiveBoth, receive, voidOf, kinds, reset, now, isVoid } = await setUp();
  const line = [{ quantity: 1, unitPrice: 1000 }];
  const inTicketYa = await receiveBoth(sale(line, now()), isVoid());
  expect(await kinds()).toEqual([["voided_in_registers", inTicketYa.data.saleNoteId]]);
  await receive(voidOf(inTicketYa));
  expect(await kinds()).toEqual([]);
  reset();
  expect(await kinds()).toEqual([["not_in_registers", inTicketYa.data.saleNoteId]]);

  const inErp = await receiveBoth(inTicketYa);
  expect(await kinds()).toEqual([["voided_in_erp", inErp.data.saleNoteId]]);
  reset();
  await receiveBoth(inTicketYa, isVoid());
  const other = await receiveBoth(sale(line, now()), { total: 1001 });
  expect(await kinds()).toEqual([["other_total", other.data.saleNoteId]]);
});

it("finds the ones without the document they asked for, or with one that is not valid or has another total", async () => {
  const { tenantId, sale, receiveBoth, saved, find, kinds, now } = await setUp();
  const line = [{ quantity: 1, unitPrice: 1000 }];
  await receiveBoth(sale(line, now()));
  const bad = { docType: "ruc" as const, docNumber: "123", name: "Sin RUC" };
  const wrong = await receiveBoth(sale(line, { ...now(), requestedDocument: "factura", customer: bad }));
  await issueRequestedDocuments(db, { tenantId });
  expect((await find()).differences).toMatchObject([
    { kind: "no_document", saleNoteId: wrong.data.saleNoteId, problem: expect.stringContaining("RUC"), document: null },
  ]);

  const good = await receiveBoth(sale(line, { ...now(), ...boleta }));
  await issueRequestedDocuments(db, { tenantId });
  const documentId = (await saved(good))?.documentId as string;
  const about = async () => (await kinds()).filter(([, id]) => id === good.data.saleNoteId).map(([kind]) => kind);
  expect(await about()).toEqual([]);
  await db.update(salesDocument).set({ status: "rejected" }).where(eq(salesDocument.id, documentId));
  expect(await about()).toEqual(["no_document"]);
});

it("a void waits a day for its document, and is in progress until then", async () => {
  const { tenantId, sale, receiveBoth, receive, voidOf, reset, inRegisters, saved, find, kinds, now, isVoid } =
    await setUp();
  const message = await receiveBoth(sale([{ quantity: 1, unitPrice: 1000 }], { ...now(), ...boleta }));
  await issueRequestedDocuments(db, { tenantId });
  await receive(voidOf(message));
  reset();
  inRegisters(message, isVoid());
  expect(await find()).toMatchObject({
    differences: [],
    days: [{ registers: { sales: 0 }, erp: { sales: 1, total: "10.00" }, differences: 0, inProgress: 1 }],
  });
  const later = [{}, systemBranches(), 25 * HOUR] as const;
  expect(await kinds(...later)).toEqual([["voided_in_registers", message.data.saleNoteId]]);

  // The sale keeps its status once nothing valid is left of its document.
  const documentId = (await saved(message))?.documentId as string;
  const [boletaRow] = await db.select().from(salesDocument).where(eq(salesDocument.id, documentId));
  const setStatus = (status: "voided" | "rejected" | "accepted") =>
    db.update(salesDocument).set({ status }).where(eq(salesDocument.id, documentId));
  const isSame = async () => {
    expect(await find(...later)).toMatchObject({
      differences: [],
      days: [{ registers: { sales: 0 }, erp: { sales: 0, total: "0.00" }, inProgress: 0 }],
    });
  };
  for (const status of ["voided", "rejected"] as const) {
    await setStatus(status);
    await isSame();
  }
  await setStatus("accepted");
  expect(await kinds(...later)).toHaveLength(1);
  const { id: _, ...rest } = boletaRow as typeof salesDocument.$inferSelect;
  await db.insert(salesDocument).values({
    ...rest,
    ...{
      type: "boleta_credit_note",
      series: "BC01",
      status: "accepted",
      affectedId: documentId,
      reasonCode: "01",
      reason: "Anulación",
    },
  });
  await isSame();
});

it("does not wait a day for a void that is known to be stuck, and says why", async () => {
  const { tenantId, sale, receiveBoth, receive, voidOf, reset, inRegisters, setSale, find, now, isVoid } =
    await setUp();
  const message = await receiveBoth(sale([{ quantity: 1, unitPrice: 1000 }], { ...now(), ...boleta }));
  await issueRequestedDocuments(db, { tenantId });
  await receive(voidOf(message));
  reset();
  inRegisters(message, isVoid());
  expect((await find()).differences).toEqual([]);
  await setSale(message, {
    documentProblem: "other",
    documentProblemDetail: "Falta la serie de las notas de crédito.",
  });
  expect((await find()).differences).toMatchObject([
    { kind: "voided_in_registers", problem: "Falta la serie de las notas de crédito." },
  ]);
});

it("does not say of a void that did not arrive why its document was not issued", async () => {
  const { tenantId, sale, receiveBoth, find, now, isVoid } = await setUp();
  const customer = { docType: "ruc" as const, docNumber: "123", name: "Sin RUC" };
  const wrong = sale([{ quantity: 1, unitPrice: 1000 }], { ...now(), requestedDocument: "factura", customer });
  await receiveBoth(wrong, isVoid());
  await issueRequestedDocuments(db, { tenantId });
  expect((await find()).differences).toMatchObject([{ kind: "voided_in_registers", problem: null }]);
});

it("each one sees the sales of their branches, and only who reads them all those without one", async () => {
  const { centro, norte, sale, inRegisters, receiveBoth, store, kinds, find, now } = await setUp();
  const line = [{ quantity: 1, unitPrice: 1000 }];
  const [south, north, loose] = [
    sale(line, now()),
    sale(line, { ...now(), ...store("store-norte") }),
    sale(line, { ...now(), ...store("store-nueva") }),
  ];
  for (const message of [south, north, loose]) inRegisters(message);
  // Of another branch: it did arrive.
  await receiveBoth(sale(line, { ...now(), ...store("store-norte") }));
  const access = (...ids: string[]) => new BranchAccess({ read: ids, write: ids });
  expect(await kinds()).toHaveLength(3);
  expect(await kinds({}, access(centro))).toEqual([["not_arrived", south.data.saleNoteId]]);
  expect((await find({}, access(centro))).days).toMatchObject([{ registers: { sales: 1 } }]);
  expect(await find()).toMatchObject({ withoutBranch: 0 });
  expect(await find({}, access(centro))).toMatchObject({ withoutBranch: 0 });
  expect(await find({ branchId: norte })).toMatchObject({
    differences: [{ kind: "not_arrived", saleNoteId: north.data.saleNoteId }],
    // In no branch, so nobody would know of it.
    withoutBranch: 1,
  });
  await expect(find({ branchId: norte }, access(centro))).rejects.toMatchObject({ status: 403 });
});

it("asks for the last 7 days or the ones chosen, all the pages, and never for too many", async () => {
  const { find, listSales, tenantId } = await setUp();
  listSales.mockResolvedValueOnce({ sales: [], next: "1|a" });
  const { from, to } = await find();
  expect((Date.parse(to) - Date.parse(from)) / 86_400_000).toBe(6);
  expect(listSales.mock.calls.map((call) => (call as unknown[])[2])).toMatchObject([{}, { after: "1|a" }]);
  await find({ from: "2026-12-01", to: "2026-12-02" });
  const range = { from: "2026-12-01T05:00:00.000Z", to: "2026-12-03T05:00:00.000Z" };
  expect(listSales).toHaveBeenLastCalledWith(env.ERP_SERVICE_SECRET, tenantId, range);
  const today = toLimaDateString(Date.now());
  // Without the last day, until today.
  const since = new Date(Date.parse(today) - 20 * 86_400_000).toISOString().slice(0, 10);
  expect(await find({ from: since }, systemBranches(), 0)).toMatchObject({ from: since, to: today });
  await expect(find({ from: "2020-01-01" })).rejects.toMatchObject({ status: 400 });
  await expect(find({ from: "2026-10-01", to: "2026-12-02" })).rejects.toMatchObject({ status: 400 });
  vi.spyOn(console, "error").mockImplementation(() => {});
  listSales.mockRejectedValueOnce(new Error("down"));
  await expect(find()).rejects.toMatchObject({ status: 503 });
});
