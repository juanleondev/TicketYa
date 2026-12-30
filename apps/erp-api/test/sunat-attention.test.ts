import { schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { FakeProvider } from "../src/einvoicing/fake";
import { systemBranches } from "../src/lib/branch-access";
import { createBranch } from "../src/services/branches";
import { issueCreditNote } from "../src/services/credit-notes";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { createParty } from "../src/services/parties";
import { issueSalesDocument } from "../src/services/sales-documents";
import { listSunatAttention, listSunatDays } from "../src/services/sunat-attention";
import { dispatchJob } from "../src/services/sunat-sending";
import { createTenant, env, useDb, writeAs } from "./helpers";

const { salesDocument } = schema;
const db = useDb();
type Status = (typeof salesDocument.$inferSelect)["status"];

async function setUp() {
  const { tenantId } = await createTenant(db);
  const as = <T>(run: Parameters<typeof writeAs<T>>[2]) => writeAs(db, tenantId, run);
  await as(addInitialIgvRate);
  const main = (await as((w) => createBranch(w, { name: "Centro", establishmentCode: "0000" }))).id;
  const north = (await as((w) => createBranch(w, { name: "Norte", establishmentCode: "0001" }))).id;
  const customer = await as((w) =>
    createParty(w, ["owner"], { docType: "ruc", docNumber: "20999999027", name: "Cliente S.A.", isCustomer: true }),
  );
  const issue = async (type: "factura" | "boleta", status: Status = "pending", branchId = main) => {
    const lines = [{ description: "Corte", quantity: "1", unitPrice: "118" }];
    const customerId = type === "factura" ? customer.id : null;
    const input = {
      branchId,
      type,
      customerId,
      currency: "PEN" as const,
      lines,
      payment: { condition: "cash" as const, payments: [{ method: "cash" as const }] },
    };
    const { id } = (await as((w) => issueSalesDocument(w, input))).document;
    if (status !== "pending") await db.update(salesDocument).set({ status }).where(eq(salesDocument.id, id));
    return id;
  };
  /** As if it had been issued days before. The database refuses it, so only here and for a moment. */
  const age = (id: string, days: number) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`alter table sales_document disable trigger user`);
      await tx.execute(sql`update sales_document set issue_date = issue_date - ${days}::int where id = ${id}`);
      await tx.execute(sql`alter table sales_document enable trigger user`);
    });
  /** In the Lima day that many days after today. */
  const list = (days: number, time = "12:00", query: { branchId?: string; page?: number; pageSize?: number } = {}) => {
    const day = toLimaDateString(new Date(Date.now() + days * 86_400_000));
    const now = new Date(`${day}T${time}:00-05:00`);
    return listSunatAttention(db, env, tenantId, systemBranches(), { page: 1, pageSize: 50, ...query }, now);
  };
  const reasonsOf = async (...when: Parameters<typeof list>) =>
    Object.fromEntries((await list(...when)).documents.map(({ id, reason }) => [id, reason]));
  const credit = async (id: string) => {
    const note = { reasonCode: "06", reason: "Devolvió todo", returnsGoods: false } as const;
    return (await as((w) => issueCreditNote(w, id, note))).document.id;
  };
  return { tenantId, main, north, issue, credit, age, list, reasonsOf };
}

describe("when a document needs attention", () => {
  it.each([
    ["factura", 3],
    ["boleta", 5],
  ] as const)("the credit note of a %s has the same days", async (type, days) => {
    const { issue, credit, list } = await setUp();
    const id = await credit(await issue(type, "accepted"));
    const [document] = (await list(days)).documents;
    expect(document).toMatchObject({ id, type: `${type}_credit_note`, reason: "due_soon", fromRegister: false });
    expect((await list(days + 1)).documents[0]?.reason).toBe("late");
  });

  it("a new one does not, and after an hour without an answer it does", async () => {
    const { tenantId, issue } = await setUp();
    await issue("factura");
    const at = async (minutes: number) => {
      const now = new Date(Date.now() + minutes * 60_000);
      const page = { page: 1, pageSize: 50 };
      return (await listSunatAttention(db, env, tenantId, systemBranches(), page, now)).total;
    };
    expect([await at(0), await at(59), await at(61)]).toEqual([0, 0, 1]);
  });

  it.each([
    ["factura", 3],
    ["boleta", 5],
  ] as const)("a %s is about to expire from the day before the last one, whatever the time", async (type, days) => {
    const { issue, list, reasonsOf } = await setUp();
    const id = await issue(type);
    expect(await reasonsOf(days - 2, "23:59")).toEqual({ [id]: "delayed" });
    expect(await reasonsOf(days - 1, "00:00")).toEqual({ [id]: "due_soon" });
    expect(await reasonsOf(days, "23:59")).toEqual({ [id]: "due_soon" });
    expect(await reasonsOf(days + 1, "00:00")).toEqual({ [id]: "late" });
    const { documents } = await list(0, "23:59");
    const lastDay = toLimaDateString(new Date(Date.now() + days * 86_400_000));
    if (documents[0]) expect(documents[0].lastDay).toBe(lastDay);
    expect((await list(1)).documents[0]?.lastDay).toBe(lastDay);
  });

  it("each state: what is settled well never appears", async () => {
    const { issue, reasonsOf, list } = await setUp();
    const ids: Partial<Record<Status, string>> = {};
    for (const status of schema.salesDocument.status.enumValues) ids[status] = await issue("boleta", status);
    const found = await reasonsOf(1);
    const byStatus = Object.fromEntries(Object.entries(ids).map(([status, id]) => [status, found[id]]));
    expect(byStatus).toEqual({
      pending: "delayed",
      sending: "delayed",
      processing: "delayed",
      unknown: "delayed",
      needs_fix: "stopped",
      conflict: "stopped",
      rejected: "stopped",
      accepted: undefined,
      expired: undefined,
      cancelled: undefined,
      superseded: undefined,
      voided: undefined,
    });
    // The deadline of a rejected one says nothing.
    expect((await reasonsOf(30))[ids.rejected ?? ""]).toBe("stopped");
    expect((await list(1)).counts).toEqual({ due_soon: 0, late: 0, stopped: 3, delayed: 4 });
  });
});

describe("issued against accepted", () => {
  it("counts each document once, by its day, and only of the branch asked", async () => {
    const { tenantId, main, north, issue, age } = await setUp();
    for (const status of schema.salesDocument.status.enumValues) await issue("boleta", status, main);
    await issue("factura", "accepted", north);
    await age(await issue("factura", "accepted", main), 1);
    const today = toLimaDateString(new Date());
    const yesterday = toLimaDateString(new Date(Date.now() - 86_400_000));
    const days = async (
      query: { branchId?: string; from?: string; to?: string; page?: number; pageSize?: number } = {},
    ) => listSunatDays(db, tenantId, systemBranches(), { page: 1, pageSize: 50, ...query });
    const none = { rejected: 0, closed: 0, open: 0 };
    const old = { day: yesterday, issued: 1, accepted: 1, ...none };
    expect((await days()).days).toEqual([
      { day: today, issued: 13, accepted: 3, rejected: 1, closed: 3, open: 6 },
      old,
    ]);
    expect((await days({ branchId: north })).days).toEqual([{ day: today, issued: 1, accepted: 1, ...none }]);
    expect((await days({ to: yesterday })).days).toEqual([old]);
    expect((await days({ from: today })).total).toBe(1);
    expect(await days({ page: 2, pageSize: 1 })).toMatchObject({ total: 2, days: [old] });
  });
});

describe("the list", () => {
  it("says which number SUNAT already has, by its last send", async () => {
    const { tenantId, issue, list } = await setUp();
    const sunat = new FakeProvider();
    const taken = await issue("boleta");
    const other = await issue("boleta");
    for (const [documentId, scenario] of [
      [taken, "conflict"],
      [other, "rejected"],
    ] as const) {
      sunat.next(scenario);
      await dispatchJob(db, env, { tenantId, documentId }, { provider: sunat });
    }
    const { documents } = await list(1);
    expect(Object.fromEntries(documents.map(({ id, registered }) => [id, registered]))).toEqual({
      [taken]: true,
      [other]: false,
    });
  });

  it("has the most urgent first, in pages, and counts all of them", async () => {
    const { issue, age, list } = await setUp();
    const delayed = await issue("boleta");
    const stopped = await issue("factura", "rejected");
    const late = await issue("factura", "unknown");
    await age(late, 2);
    const dueSoon = await issue("factura");
    const all = await list(2);
    expect(all.documents.map(({ id }) => id)).toEqual([dueSoon, late, stopped, delayed]);
    const second = await list(2, "12:00", { page: 2, pageSize: 3 });
    expect(second.documents.map(({ id }) => id)).toEqual([delayed]);
    expect([second.total, second.counts]).toEqual([4, { due_soon: 1, late: 1, stopped: 1, delayed: 1 }]);
  });

  it("filters by branch, and never has the ones of another business", async () => {
    const { main, north, issue, list } = await setUp();
    const other = await setUp();
    await other.issue("factura", "rejected");
    const here = await issue("factura", "rejected", main);
    const there = await issue("factura", "rejected", north);
    const idsOf = async (branchId?: string) => (await list(0, "12:00", { branchId })).documents.map(({ id }) => id);
    expect([await idsOf(main), await idsOf(north)]).toEqual([[here], [there]]);
    expect((await idsOf()).sort()).toEqual([here, there].sort());
  });

  it("says when nothing can be sent, for lack of a certificate", async () => {
    const { tenantId } = await setUp();
    const query = { page: 1, pageSize: 50 };
    const sending = async (ERP_ENV: string) =>
      (await listSunatAttention(db, { ...env, ERP_ENV }, tenantId, systemBranches(), query)).sending;
    expect([await sending("development"), await sending("staging")]).toEqual(["on", "not_ready"]);
  });

  it("says the last reason SUNAT gave, also when a later answer has none", async () => {
    const { tenantId, issue, list } = await setUp();
    const id = await issue("factura");
    const sunat = new FakeProvider();
    sunat.next("conflict");
    await dispatchJob(db, env, { tenantId, documentId: id }, { provider: sunat });
    const [document] = (await list(0)).documents;
    expect(document).toMatchObject({ id, status: "conflict", reason: "stopped" });
    expect(document?.issues).toEqual([{ code: expect.any(String), message: expect.any(String) }]);
  });
});
