import { schema } from "@ticketya/erp-db";
import { and, asc, eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { FakeProvider, type FakeScenario } from "../src/einvoicing/fake";
import { systemBranches } from "../src/lib/branch-access";
import type { IssueCreditNoteRequest } from "../src/schemas/sales-documents";
import { createBranch, updateBranch } from "../src/services/branches";
import { closeVoid } from "../src/services/close-void";
import { issueCreditNote } from "../src/services/credit-notes";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { createParty } from "../src/services/parties";
import { units } from "../src/services/product-catalogs";
import { createProduct } from "../src/services/products";
import { defaultWarehouse, getSalesDocument, issueSalesDocument } from "../src/services/sales-documents";
import { requestVoid } from "../src/services/sales-voids";
import { applyCount, saveCountLines, startCount } from "../src/services/stock-counts";
import { listSunatAttention } from "../src/services/sunat-attention";
import {
  dispatchJob,
  findOverdue,
  getVoidSending,
  resumeSending,
  retryVoid,
  wakeDocuments,
} from "../src/services/sunat-sending";
import { createTenant, env, useDb, writeAs } from "./helpers";

const { auditLog, salesDocument, salesVoid, stockBalance, sunatFile } = schema;
const db = useDb();
const MINUTE = 60_000;
const REASON = { reason: "Error en el RUC", notDelivered: true, goodsLeft: true } as const;
const NOTE: IssueCreditNoteRequest = { reasonCode: "06", reason: "Devolvió todo", returnsGoods: true };

/** Accepted sales on credit of 2 nails at S/ 59, a clock and a fake SUNAT that is told what to answer. */
async function setUp() {
  const { tenantId } = await createTenant(db);
  const as = <T>(run: Parameters<typeof writeAs<T>>[2]) => writeAs(db, tenantId, run);
  await as(addInitialIgvRate);
  const branchId = (await as((w) => createBranch(w, { name: "Centro", establishmentCode: "0000" }))).id;
  const unit = await as((w) => units.create(w, { name: "Unidad", sunatCode: "NIU" }));
  const nail = (await as((w) => createProduct(w, ["owner"], { name: "Clavo", unitId: unit.id }))).id;
  const { id: customerId } = await as((w) =>
    createParty(w, ["owner"], {
      docType: "ruc",
      docNumber: "20999999027",
      name: "Cliente S.A.",
      isCustomer: true,
      paymentTermDays: 30,
      creditLimit: "10000",
    }),
  );
  const sunat = new FakeProvider();
  let clock = Date.now() + MINUTE;
  const options = { provider: sunat, now: () => new Date(clock) };
  const issue = async (type: "factura" | "boleta" = "factura") => {
    const lines = [{ productId: nail, quantity: "2", unitPrice: "59" }];
    const payment = { condition: "credit" } as const;
    const input = { branchId, type, customerId, currency: "PEN" as const, lines, payment };
    return (await as((w) => issueSalesDocument(w, input))).document.id;
  };
  const accepted = async (type?: "factura" | "boleta") => {
    const documentId = await issue(type);
    await dispatchJob(db, env, { tenantId, documentId }, options);
    return documentId;
  };
  const request = (id: string, goodsLeft = true) => as((w) => requestVoid(w, id, { ...REASON, goodsLeft }));
  /** Goes to when it asked to be called again, like the queue does. */
  const follow = async (documentId: string, voidId: string, runs = 5) => {
    for (let n = 0; n < runs; n++) {
      const at = await dispatchJob(db, env, { tenantId, voidId }, options);
      if (!at) break;
      clock = Math.max(clock, at.getTime());
    }
    const { status, attempts } = await getVoidSending(db, tenantId, systemBranches(), documentId);
    return { status, calls: attempts.map(({ kind, outcome }) => `${kind}:${outcome}`) };
  };
  const documentOf = (id: string) => getSalesDocument(db, tenantId, systemBranches(), id);
  /** Status, debt and stock: what a void changes, and only when it is done. */
  const stateOf = async (id: string) => {
    const { status, payment } = await documentOf(id);
    const [stock] = await db.select().from(stockBalance).where(eq(stockBalance.productId, nail));
    return [status, payment?.balance, stock?.quantity];
  };
  const filesOf = async (voidId: string) =>
    (await db.select().from(sunatFile).where(eq(sunatFile.voidId, voidId)).orderBy(asc(sunatFile.id))).map(
      ({ fileName }) => fileName.split("-").at(-1),
    );
  const pass = (days: number) => {
    clock += days * 24 * 60 * MINUTE;
  };
  return {
    tenantId,
    as,
    branchId,
    nail,
    sunat,
    issue,
    accepted,
    request,
    follow,
    documentOf,
    stateOf,
    filesOf,
    pass,
    options,
  };
}

const VALID = ["accepted", "118.00", "-2.0000"];
const VOIDED = ["voided", "0.00", "0.0000"];

describe("each answer of SUNAT", () => {
  it.each<["factura" | "boleta", FakeScenario, string, string[]]>([
    ["factura", "accepted", "done", ["send:processing", "lookup:voided"]],
    ["boleta", "accepted", "done", ["send:processing", "lookup:voided"]],
    ["factura", "refused", "refused", ["send:processing", "lookup:refused"]],
    ["factura", "invalid", "needs_fix", ["send:not_reported"]],
    ["factura", "timeout_after_accepting", "done", ["send:unknown", "lookup:voided"]],
    // First its number is taken, and with another number, its document is already voided.
    [
      "boleta",
      "timeout_after_accepting",
      "done",
      ["send:unknown", "send:already_registered", "send:already_registered"],
    ],
  ])("a %s with %s ends as %s", async (type, scenario, status, calls) => {
    const { sunat, accepted, request, follow, stateOf } = await setUp();
    const id = await accepted(type);
    const { id: voidId } = await request(id);
    expect(await stateOf(id)).toEqual(VALID);
    sunat.next(scenario);
    expect(await follow(id, voidId)).toEqual({ status, calls });
    expect(await stateOf(id)).toEqual(status === "done" ? VOIDED : VALID);
  });

  it("undoes the sale once, and says who changed the document", async () => {
    const { tenantId, accepted, request, follow, stateOf, pass, options } = await setUp();
    const id = await accepted();
    const { id: voidId } = await request(id);
    await dispatchJob(db, env, { tenantId, voidId }, options);
    pass(1);
    await Promise.all([follow(id, voidId), follow(id, voidId), follow(id, voidId)]);
    expect(await stateOf(id)).toEqual(VOIDED);
    const entries = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, "sales_document.voided")));
    expect(entries).toMatchObject([{ entityId: id, userId: null, after: { status: "voided", reason: REASON.reason } }]);
  });

  it.each([
    [true, "10.0000"],
    [false, "8.0000"],
  ])("counted since the sale, and its goods left: %s", async (goodsLeft, stock) => {
    const { as, branchId, nail, accepted, request, follow, stateOf } = await setUp();
    const id = await accepted();
    const warehouseId = await as((w) => defaultWarehouse(w, branchId));
    // The shelf has 8: with the goods of the sale, or without them.
    const { id: countId } = await as((w) => startCount(w, { warehouseId, familyId: null, note: null }));
    await as((w) => saveCountLines(w, countId, { lines: [{ productId: nail, quantity: "8" }] }));
    await as((w) => applyCount(w, countId));
    const { id: voidId } = await request(id, goodsLeft);
    await follow(id, voidId);
    expect(await stateOf(id)).toEqual(["voided", "0.00", stock]);
  });

  it("goods that were back before a count, which was before the answer of SUNAT, are not added again", async () => {
    const { as, branchId, nail, accepted, request, follow, stateOf } = await setUp();
    const id = await accepted();
    const { id: voidId } = await request(id);
    const warehouseId = await as((w) => defaultWarehouse(w, branchId));
    const { id: countId } = await as((w) => startCount(w, { warehouseId, familyId: null, note: null }));
    await as((w) => saveCountLines(w, countId, { lines: [{ productId: nail, quantity: "10" }] }));
    await as((w) => applyCount(w, countId));
    await follow(id, voidId);
    expect(await stateOf(id)).toEqual(["voided", "0.00", "10.0000"]);
  });

  it("a ticket that says that it was already voided does not ask for ever", async () => {
    const { sunat, accepted, request, follow, stateOf } = await setUp();
    const id = await accepted();
    const { id: voidId } = await request(id);
    const real = sunat.getVoidStatus.bind(sunat);
    sunat.getVoidStatus = async (ref, ticket) => {
      const answer = await real(ref, ticket);
      return ticket ? { kind: "already_registered", what: "document", issues: [] } : answer;
    };
    const calls = ["send:processing", "lookup:already_registered", "lookup:voided"];
    expect(await follow(id, voidId)).toEqual({ status: "done", calls });
    expect(await stateOf(id)).toEqual(VOIDED);
  });

  it("a number that another system used is changed for the next one", async () => {
    const { sunat, accepted, request, follow, filesOf } = await setUp();
    const id = await accepted();
    const { id: voidId } = await request(id);
    sunat.next("conflict");
    expect((await follow(id, voidId)).status).toBe("done");
    expect(await filesOf(voidId)).toEqual(["50001", "50002"]);
  });

  it("the same notice goes again after a failure of SUNAT", async () => {
    const { sunat, accepted, request, follow, filesOf } = await setUp();
    const id = await accepted();
    const { id: voidId } = await request(id);
    sunat.next("unavailable", "timeout_before_arriving");
    expect((await follow(id, voidId, 9)).status).toBe("done");
    expect(await filesOf(voidId)).toEqual(["50001"]);
  });

  it("notices of a day never share a number", async () => {
    const { tenantId, accepted, request, options, filesOf } = await setUp();
    const ids = [await accepted(), await accepted(), await accepted()];
    const voids = [];
    for (const id of ids) voids.push((await request(id)).id);
    await Promise.all(voids.map((voidId) => dispatchJob(db, env, { tenantId, voidId }, options)));
    expect((await Promise.all(voids.map(filesOf))).flat().sort()).toEqual(["50001", "50002", "50003"]);
  });
});

describe("the days run out", () => {
  it("one that never left is late, and the document can be credited", async () => {
    const { as, sunat, accepted, request, follow, stateOf, pass } = await setUp();
    const id = await accepted();
    const { id: voidId } = await request(id);
    pass(8);
    expect(await follow(id, voidId)).toEqual({ status: "late", calls: ["send:late"] });
    expect(await stateOf(id)).toEqual(VALID);
    expect((await as((w) => issueCreditNote(w, id, NOTE))).document.type).toBe("factura_credit_note");
    // It never reached SUNAT.
    expect(
      (await sunat.getVoidStatus({ issuerRuc: "20999999991", type: "factura", series: "F001", number: 1 })).kind,
    ).toBe("not_found");
  });

  it("nobody can ask for it, and the credit note is offered", async () => {
    const { accepted, request } = await setUp();
    const id = await accepted();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 8 * 24 * 60 * MINUTE });
    try {
      await expect(request(id)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("7 días") });
    } finally {
      vi.useRealTimers();
    }
  });

  it("one that SUNAT has goes on", async () => {
    const { tenantId, accepted, request, follow, pass, options } = await setUp();
    const id = await accepted();
    const { id: voidId } = await request(id);
    await dispatchJob(db, env, { tenantId, voidId }, options);
    pass(8);
    expect((await follow(id, voidId)).status).toBe("done");
  });
});

describe("one at a time", () => {
  it("no second void and no credit note until it fails", async () => {
    const { as, sunat, accepted, request, follow, documentOf } = await setUp();
    const id = await accepted();
    const { id: voidId } = await request(id);
    await expect(request(id)).rejects.toMatchObject({ status: 409 });
    await expect(as((w) => issueCreditNote(w, id, NOTE))).rejects.toMatchObject({ status: 409 });
    sunat.next("refused");
    await follow(id, voidId);
    expect((await documentOf(id)).void).toMatchObject({ status: "refused", reason: REASON.reason });
    // SUNAT may be asked again.
    expect((await request(id)).void.status).toBe("pending");
  });

  it("a void and a credit note at the same time leave only one", async () => {
    const { as, accepted, request } = await setUp();
    for (let n = 0; n < 4; n++) {
      const id = await accepted();
      const results = await Promise.allSettled([request(id), as((w) => issueCreditNote(w, id, NOTE))]);
      expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
      expect(results.find(({ status }) => status === "rejected")).toMatchObject({ reason: { status: 409 } });
    }
  });

  it("not with a credit note, nor for one, nor before SUNAT accepts", async () => {
    const { as, issue, accepted, request } = await setUp();
    await expect(request(await issue())).rejects.toMatchObject({ status: 409 });
    const id = await accepted();
    const { document } = await as((w) => issueCreditNote(w, id, NOTE));
    await expect(request(id)).rejects.toMatchObject({ status: 409 });
    await expect(request(document.id)).rejects.toMatchObject({ status: 409 });
    await db.update(salesDocument).set({ status: "rejected" }).where(eq(salesDocument.id, document.id));
    expect((await request(id)).void.status).toBe("pending");
  });
});

describe("the queue", () => {
  it("finds a void whose message got lost, and wakes it with the documents", async () => {
    const { tenantId, as, accepted, request } = await setUp();
    const { id: voidId } = await request(await accepted());
    const mine = (await findOverdue(db, new Date(Date.now() + 60 * MINUTE))).filter((job) => job.tenantId === tenantId);
    expect(mine).toEqual([{ tenantId, voidId }]);
    expect(await as(wakeDocuments)).toEqual([{ tenantId, voidId }]);
  });

  it("a person tries again one with wrong data, and never one that ended", async () => {
    const { as, sunat, accepted, request, follow, filesOf } = await setUp();
    const id = await accepted();
    const { id: voidId } = await request(id);
    sunat.next("invalid");
    await follow(id, voidId);
    await as((w) => retryVoid(w, id));
    expect((await follow(id, voidId)).status).toBe("done");
    expect(await filesOf(voidId)).toEqual(["50001", "50002"]);
    await expect(as((w) => retryVoid(w, id))).rejects.toMatchObject({ status: 409 });
  });

  it("the account that is blocked stops it, and it goes on when resumed", async () => {
    const { tenantId, as, sunat, accepted, request, follow } = await setUp();
    const id = await accepted();
    const { id: voidId } = await request(id);
    sunat.next("account_blocked");
    expect(await follow(id, voidId)).toEqual({ status: "pending", calls: ["send:account_blocked"] });
    await expect(as((w) => retryVoid(w, id))).rejects.toMatchObject({ status: 409 });
    expect(await as(resumeSending)).toEqual([{ tenantId, voidId }]);
    expect((await follow(id, voidId)).status).toBe("done");
  });

  it("the database keeps one open void per document", async () => {
    const { tenantId, accepted, request } = await setUp();
    const documentId = await accepted();
    await request(documentId);
    const again = db
      .insert(salesVoid)
      .values({ tenantId, documentId, reason: "Otra vez", goodsLeft: true, requestedBy: "u" });
    await expect(again).rejects.toMatchObject({ cause: { constraint: "sales_void_current_idx" } });
  });
});

describe("closed by hand", () => {
  const reason = "SUNAT no responde hace días";
  const LOOK_FIRST = "Antes busca el comprobante en el portal de SUNAT y mira si está anulado.";

  /** One that SUNAT never answers, sent `days` ago. */
  async function stuck(days = 0) {
    const all = await setUp();
    const id = await all.accepted();
    const { id: voidId } = await all.request(id);
    all.sunat.next("timeout_after_accepting");
    await dispatchJob(db, env, { tenantId: all.tenantId, voidId }, all.options);
    all.pass(days);
    const close = (as: "done" | "late", checkedInSunat = true) =>
      all.as((w) => closeVoid(w, id, { as, reason, checkedInSunat }, all.options.now()));
    const statusOf = async () => (await getVoidSending(db, all.tenantId, systemBranches(), id)).status;
    return { ...all, id, voidId, close, statusOf };
  }

  it("as done does the same as SUNAT, once", async () => {
    const { tenantId, id, voidId, close, stateOf, follow, statusOf } = await stuck(1);
    await expect(close("done", false)).rejects.toMatchObject({ status: 409, message: LOOK_FIRST });
    await close("done");
    expect(await stateOf(id)).toEqual(VOIDED);
    await expect(close("done")).rejects.toMatchObject({ status: 409, message: "Esta anulación ya terminó." });
    // The queue leaves it alone.
    await follow(id, voidId);
    expect(await statusOf()).toBe("done");
    expect(await stateOf(id)).toEqual(VOIDED);
    const log = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, "sales_void.closed")));
    expect(log).toMatchObject([
      { before: { status: "unknown" }, after: { document: "F001-1", status: "done", reason, checkedInSunat: true } },
    ]);
  });

  it("as late only half an hour after what SUNAT may have, and the document can be credited", async () => {
    const { as, id, close, stateOf, pass } = await stuck();
    pass(15 / (24 * 60));
    await expect(close("late", false)).rejects.toMatchObject({ status: 409, message: LOOK_FIRST });
    await expect(close("late")).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("SUNAT todavía puede anularlo"),
    });
    pass(20 / (24 * 60));
    await close("late");
    expect(await stateOf(id)).toEqual(VALID);
    expect((await as((w) => issueCreditNote(w, id, NOTE))).document.type).toBe("factura_credit_note");
  });

  it("the same with a ticket that SUNAT never settles", async () => {
    const { tenantId, as, accepted, request, stateOf, pass, options } = await setUp();
    const id = await accepted();
    const { id: voidId } = await request(id);
    await dispatchJob(db, env, { tenantId, voidId }, options);
    const late = () => as((w) => closeVoid(w, id, { as: "late", reason, checkedInSunat: true }, options.now()));
    pass(0.5);
    await expect(late()).rejects.toMatchObject({ status: 409 });
    pass(1);
    await late();
    expect(await stateOf(id)).toEqual(VALID);
  });

  it("one that SUNAT never answers, however many times it is sent again", async () => {
    const { tenantId, as, sunat, accepted, request, stateOf, pass, options } = await setUp();
    const id = await accepted("boleta");
    const { id: voidId } = await request(id);
    for (let n = 0; n < 4; n++) {
      sunat.next("timeout_before_arriving");
      await dispatchJob(db, env, { tenantId, voidId }, options);
      pass(1 / 24);
    }
    const { status, attempts } = await getVoidSending(db, tenantId, systemBranches(), id);
    expect([status, attempts.length]).toEqual(["unknown", 4]);
    await as((w) => closeVoid(w, id, { as: "late", reason, checkedInSunat: true }, options.now()));
    expect(await stateOf(id)).toEqual(VALID);
  });

  it("a notice that SUNAT refused does not count, also when its ticket said it", async () => {
    const { tenantId, as, sunat, accepted, request, stateOf, pass, options } = await setUp();
    const id = await accepted();
    const { id: voidId } = await request(id);
    await dispatchJob(db, env, { tenantId, voidId }, options);
    vi.spyOn(sunat, "getVoidStatus").mockResolvedValueOnce({
      kind: "not_reported",
      retryable: false,
      accountProblem: true,
      receipt: null,
      issues: [{ code: "2325", message: "Certificado malo" }],
    });
    pass(1 / 24);
    await dispatchJob(db, env, { tenantId, voidId }, options);
    expect((await getVoidSending(db, tenantId, systemBranches(), id)).status).toBe("pending");
    await as((w) => closeVoid(w, id, { as: "late", reason, checkedInSunat: false }, options.now()));
    expect(await stateOf(id)).toEqual(VALID);
  });

  it("as done after it ended as late, when SUNAT voided it anyway, unless it has a credit note", async () => {
    const { id, close, stateOf } = await stuck(1);
    await close("late");
    await expect(close("late")).rejects.toMatchObject({ status: 409, message: "Esta anulación ya terminó." });
    await close("done");
    expect(await stateOf(id)).toEqual(VOIDED);

    const other = await stuck(1);
    await other.close("late");
    await other.as((w) => issueCreditNote(w, other.id, NOTE));
    await expect(other.close("done")).rejects.toMatchObject({
      status: 409,
      message: "Este comprobante tiene una nota de crédito, así que no se puede anular.",
    });
    expect(await other.stateOf(other.id)).toEqual(VALID);
  });

  it("one that SUNAT never had needs nobody to look", async () => {
    const { as, sunat, accepted, request, follow, stateOf, options } = await setUp();
    const id = await accepted();
    const { id: voidId } = await request(id);
    sunat.next("invalid");
    expect((await follow(id, voidId)).status).toBe("needs_fix");
    await as((w) => closeVoid(w, id, { as: "late", reason, checkedInSunat: false }, options.now()));
    expect(await stateOf(id)).toEqual(VALID);
    await request(id);
  });

  it("not while its worker waits for the answer", async () => {
    const { tenantId, as, sunat, accepted, request, options } = await setUp();
    const id = await accepted();
    const { id: voidId } = await request(id);
    let refused: unknown;
    const send = sunat.void.bind(sunat);
    vi.spyOn(sunat, "void").mockImplementation(async (payload) => {
      refused = await as((w) => closeVoid(w, id, { as: "done", reason, checkedInSunat: true }, options.now())).catch(
        (error) => error,
      );
      return send(payload);
    });
    await dispatchJob(db, env, { tenantId, voidId }, options);
    expect(refused).toMatchObject({ status: 409, message: expect.stringContaining("se está enviando") });
  });
});

describe("what its owner must look at", () => {
  async function watch() {
    const all = await setUp();
    const { tenantId, accepted, request, sunat, options, as, follow } = all;
    const id = await accepted();
    const voidWith = async (...scenarios: FakeScenario[]) => {
      const { id: voidId } = await request(id);
      sunat.next(...scenarios);
      await follow(id, voidId);
      return voidId;
    };
    const list = () =>
      listSunatAttention(db, env, tenantId, systemBranches(), { page: 1, pageSize: 50 }, options.now());
    const seen = async () => (await list()).voids.map(({ documentId, status }) => [documentId, status]);
    const close = (as_: "done" | "late") =>
      as((w) => closeVoid(w, id, { as: as_, reason: "Lo vi en el portal", checkedInSunat: true }, options.now()));
    return { ...all, id, voidWith, list, seen, close };
  }

  it("one that SUNAT refused, for a week or until it is credited", async () => {
    const { as, id, voidWith, list, seen, pass } = await watch();
    await voidWith("refused");
    const { total, voidTotal, voids } = await list();
    expect([total, voidTotal]).toEqual([0, 1]);
    expect(voids[0]).toMatchObject({
      documentId: id,
      status: "refused",
      type: "factura",
      customerName: "Cliente S.A.",
    });
    expect(voids[0]?.issues).toHaveLength(1);
    expect(Date.parse(voids[0]?.lastDay ?? "") - Date.parse(voids[0]?.issueDate ?? "")).toBe(7 * 24 * 60 * MINUTE);
    pass(8);
    expect(await seen()).toEqual([]);
    pass(-8);
    await as((w) => issueCreditNote(w, id, NOTE));
    expect(await seen()).toEqual([]);
  });

  it("one with wrong data, until its owner closes it", async () => {
    const { id, voidWith, seen, close, pass } = await watch();
    await voidWith("invalid");
    expect(await seen()).toEqual([[id, "needs_fix"]]);
    pass(30);
    expect(await seen()).toEqual([[id, "needs_fix"]]);
    await close("late");
    expect(await seen()).toEqual([]);
  });

  it("one without an answer for a day, and only the last of each document", async () => {
    const { id, voidWith, request, seen, pass } = await watch();
    await voidWith("refused");
    await request(id);
    expect(await seen()).toEqual([]);
    pass(1);
    expect(await seen()).toEqual([[id, "pending"]]);
  });

  it("one without an answer for an hour when its days end", async () => {
    const { id, request, seen, pass } = await watch();
    await request(id);
    pass(2 / 24);
    expect(await seen()).toEqual([]);
    await db.transaction(async (tx) => {
      await tx.execute(sql`alter table sales_document disable trigger user`);
      await tx.execute(sql`update sales_document set issue_date = issue_date - 6 where id = ${id}`);
      await tx.execute(sql`alter table sales_document enable trigger user`);
    });
    expect(await seen()).toEqual([[id, "pending"]]);
  });

  it("its branch stays open until it is over", async () => {
    const { as, branchId, voidWith, close } = await watch();
    await as((w) => createBranch(w, { name: "Norte", establishmentCode: "0001" }));
    await as((w) => w.tx.update(schema.stockBalance).set({ quantity: "0" }).where(eq(stockBalance.tenantId, w.tenantId)));
    await voidWith("invalid");
    const shut = () => as((w) => updateBranch(w, branchId, { active: false }));
    await expect(shut()).rejects.toMatchObject({ status: 409, message: expect.stringContaining("anulaciones") });
    await close("late");
    expect((await shut()).active).toBe(false);
  });

  it("nothing of one that SUNAT voided", async () => {
    const { voidWith, seen, documentOf, id, pass } = await watch();
    await voidWith("accepted");
    pass(2);
    expect((await documentOf(id)).status).toBe("voided");
    expect(await seen()).toEqual([]);
  });
});
