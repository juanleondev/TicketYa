import { randomUUID } from "node:crypto";
import { schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { FakeProvider, type FakeScenario } from "../src/einvoicing/fake";
import type { StatusOutcome } from "../src/einvoicing/provider";
import { readCertificate } from "../src/einvoicing/sunat/certificate";
import { systemBranches } from "../src/lib/branch-access";
import type { PaymentRequest } from "../src/schemas/sales-documents";
import type { CloseDocumentRequest } from "../src/schemas/sunat-sending";
import { createBranch } from "../src/services/branches";
import { closeDocument } from "../src/services/close-document";
import { issueCreditNote } from "../src/services/credit-notes";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { createParty } from "../src/services/parties";
import { issueSalesDocument, readSalesDocument } from "../src/services/sales-documents";
import { saveSunatAccount } from "../src/services/sunat-account";
import {
  dispatchJob,
  fakeStore,
  findOverdue,
  getDocumentSending,
  getSending,
  resumeSending,
  retryDocument,
  wakeDocuments,
} from "../src/services/sunat-sending";
import { newPfx } from "./einvoicing/certificates";
import { createTenant, env, useDb, writeAs } from "./helpers";

const { auditLog, salesDocument, sunatAccount, sunatAnswer, sunatFile, sunatPause } = schema;
const db = useDb();
const MINUTE = 60_000;
const CASH: PaymentRequest = { condition: "cash", payments: [{ method: "cash" }] };

/** A business with a clock of its own and a fake SUNAT that is told what to answer. */
async function setUp() {
  const { tenantId } = await createTenant(db);
  const as = <T>(run: Parameters<typeof writeAs<T>>[2]) => writeAs(db, tenantId, run);
  await as(addInitialIgvRate);
  const branchId = (await as((w) => createBranch(w, { name: "Centro", establishmentCode: "0000" }))).id;
  const customer = await as((w) =>
    createParty(w, ["owner"], {
      docType: "ruc",
      docNumber: "20999999027",
      name: "Cliente S.A.",
      isCustomer: true,
      paymentTermDays: 30,
      creditLimit: "1000",
    }),
  );
  const sunat = new FakeProvider();
  let clock = Date.now() + MINUTE;
  const issue = async (type: "factura" | "boleta" = "factura", text = "Corte", payment: PaymentRequest = CASH) => {
    const lines = [{ description: text, quantity: "1", unitPrice: "118" }];
    const customerId = type === "factura" ? customer.id : null;
    const input = { branchId, type, customerId, currency: "PEN" as const, lines, payment };
    return (await as((w) => issueSalesDocument(w, input))).document.id;
  };
  const dispatch = (documentId: string, more = {}) =>
    dispatchJob(db, env, { tenantId, documentId }, { provider: sunat, now: () => new Date(clock), ...more });
  const sendingOf = (id: string) => getDocumentSending(db, tenantId, systemBranches(), id);
  /** Goes to when it asked to be called again, like the queue does. */
  const follow = async (id: string, runs = 1) => {
    let at: Date | null = null;
    for (let n = 0; n < runs; n++) {
      if (at) clock = at.getTime();
      at = await dispatch(id);
      if (!at) break;
    }
    const { status, attempts } = await sendingOf(id);
    return { at, status, calls: attempts.map(({ kind, outcome }) => `${kind}:${outcome}`) };
  };
  const pass = (minutes: number) => {
    clock += minutes * MINUTE;
  };
  const filesOf = (id: string) =>
    db.select().from(sunatFile).where(eq(sunatFile.documentId, id)).orderBy(asc(sunatFile.id));
  return { tenantId, as, sunat, issue, dispatch, follow, pass, sendingOf, filesOf, now: () => new Date(clock) };
}

/** Fictitious, and it does not name the RUC. */
const saveAccount = (as: Awaited<ReturnType<typeof setUp>>["as"]) => {
  const request = { sol: { user: "USUARIO1", password: "clave" } };
  const opened = { ...readCertificate(newPfx("x"), "x"), rucs: [] };
  return as((w) => saveSunatAccount(w, env, request, opened));
};

describe("one document", () => {
  it.each<[FakeScenario, string, string[]]>([
    ["accepted", "accepted", ["send:accepted"]],
    ["observed", "accepted", ["send:accepted"]],
    ["rejected", "rejected", ["send:rejected"]],
    ["invalid", "needs_fix", ["send:not_reported"]],
    ["conflict", "conflict", ["send:already_registered", "lookup:accepted"]],
  ])("%s ends as %s", async (scenario, status, calls) => {
    const { sunat, issue, follow, sendingOf } = await setUp();
    sunat.next(scenario);
    const id = await issue();
    expect(await follow(id)).toEqual({ at: null, status, calls });
    expect((await sendingOf(id)).nextTryAt).toBeNull();
  });

  it("keeps the signed answer, the file and who changed the state", async () => {
    const { tenantId, issue, follow, filesOf, sendingOf } = await setUp();
    const id = await issue();
    await follow(id);
    const [file] = await filesOf(id);
    expect(file?.xml).toContain("<Invoice");
    expect(file?.fileName).toBe("20999999991-01-F001-1");
    const [answer] = await db.select().from(sunatAnswer).where(eq(sunatAnswer.tenantId, tenantId));
    expect(answer?.receipt?.subarray(0, 2).toString()).toBe("PK");
    expect(JSON.stringify(answer?.detail)).not.toContain("receipt");
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, "sales_document.sent")));
    expect(entry).toMatchObject({ userId: null, before: { status: "pending" }, after: { status: "accepted" } });
    expect(await sendingOf(id)).toMatchObject({ hash: file?.hash, attempts: [{ hasReceipt: true }] });
  });

  it("a credit factura tells SUNAT when each instalment is paid", async () => {
    const { issue, follow, filesOf } = await setUp();
    const instalments = [7, 30].map((days, index) => ({
      amount: index ? "100.00" : "18.00",
      dueDate: toLimaDateString(Date.now() + days * 24 * 60 * MINUTE),
    }));
    const id = await issue("factura", "Corte", { condition: "credit", instalments });
    expect((await follow(id)).status).toBe("accepted");
    const xml = (await filesOf(id))[0]?.xml ?? "";
    expect(xml).toContain("<cbc:PaymentMeansID>Credito</cbc:PaymentMeansID>");
    expect(xml).not.toContain("Contado");
    for (const { amount, dueDate } of instalments) {
      expect(xml).toMatch(
        new RegExp(`<cbc:Amount currencyID="PEN">${amount}</cbc:Amount>\\s*<cbc:PaymentDueDate>${dueDate}`),
      );
    }
  });

  it("a credit note goes out naming what it credits", async () => {
    const { tenantId, as, sunat, issue, follow, filesOf } = await setUp();
    const id = await issue("factura", "Corte", { condition: "credit" });
    await follow(id);
    const credited = async () => (await readSalesDocument(db, tenantId, systemBranches(), id)).receivable?.credited;
    const input = { reasonCode: "01", reason: "Se anuló la venta", returnsGoods: false } as const;
    sunat.next("rejected");
    await follow((await as((w) => issueCreditNote(w, id, input))).document.id);
    expect(await credited()).toBe("0.00");
    const note = (await as((w) => issueCreditNote(w, id, input))).document;
    expect(await follow(note.id)).toMatchObject({ status: "accepted", calls: ["send:accepted"] });
    const [file] = await filesOf(note.id);
    expect(file?.fileName).toBe("20999999991-07-FC01-2");
    expect(file?.xml).toContain("<cbc:ReferenceID>F001-1</cbc:ReferenceID>");
    // And only then the customer owes nothing.
    expect(await credited()).toBe("118.00");
  });

  it("SUNAT is down: asks, sends the same file again, and waits longer each time", async () => {
    const { sunat, issue, dispatch, follow, pass, filesOf, now } = await setUp();
    sunat.next("unavailable", "unavailable");
    const id = await issue();
    const started = now().getTime();
    expect((await dispatch(id))?.getTime()).toBe(started + MINUTE);
    // Too early: another message has it.
    expect(await dispatch(id, { now: () => new Date(started - MINUTE) })).toBeNull();
    pass(1);
    expect((await dispatch(id))?.getTime()).toBe(started + 6 * MINUTE);
    pass(5);
    const { status, calls } = await follow(id);
    expect(status).toBe("accepted");
    expect(calls).toEqual([
      "send:not_reported",
      "lookup:not_found",
      "send:not_reported",
      "lookup:not_found",
      "send:accepted",
    ]);
    expect(await filesOf(id)).toHaveLength(1);
  });

  it("a factura without answer that did arrive is not sent again", async () => {
    const { sunat, issue, follow } = await setUp();
    sunat.next("timeout_after_accepting");
    const id = await issue();
    expect(await follow(id, 2)).toMatchObject({ status: "accepted", calls: ["send:unknown", "lookup:accepted"] });
  });

  it("a factura without answer that did not arrive waits five minutes and goes again", async () => {
    const { sunat, issue, follow } = await setUp();
    sunat.next("timeout_before_arriving");
    const id = await issue();
    const { status, calls } = await follow(id, 3);
    expect(status).toBe("accepted");
    expect(calls).toEqual(["send:unknown", "lookup:not_found", "lookup:not_found", "send:accepted"]);
  });

  it("a boleta, which cannot be looked up, is sent again after five minutes", async () => {
    const { sunat, issue, follow, filesOf } = await setUp();
    sunat.next("timeout_after_accepting");
    const id = await issue("boleta");
    expect(await follow(id, 3)).toMatchObject({
      status: "accepted",
      calls: ["send:unknown", "send:already_registered"],
    });
    expect(await filesOf(id)).toHaveLength(1);
  });

  it("processing is asked for until it is settled", async () => {
    const { sunat, issue, follow } = await setUp();
    sunat.next("processing");
    const id = await issue();
    sunat.nextStatus({ kind: "processing" });
    expect(await follow(id, 2)).toMatchObject({ status: "processing" });
  });

  it("while SUNAT cannot say, one that may have arrived is never sent again", async () => {
    const { sunat, issue, follow } = await setUp();
    sunat.next("timeout_before_arriving");
    const down: StatusOutcome = { kind: "unknown", issues: [] };
    sunat.nextStatus(down, down, down);
    const { status, calls } = await follow(await issue(), 4);
    expect([status, calls]).toEqual([
      "unknown",
      ["send:unknown", "lookup:unknown", "lookup:unknown", "lookup:unknown"],
    ]);
  });
});

describe("one worker at a time", () => {
  it("ten messages of the same document send it once", async () => {
    const { issue, dispatch, sendingOf } = await setUp();
    const id = await issue();
    await Promise.all(Array.from({ length: 10 }, () => dispatch(id)));
    expect((await sendingOf(id)).attempts).toHaveLength(1);
  });

  it("a worker that dies while sending leaves it unknown, and the same message follows it", async () => {
    const { sunat, issue, dispatch, follow, pass, sendingOf, now } = await setUp();
    const id = await issue();
    const issueFile = sunat.issue.bind(sunat);
    // It arrived, and the worker died before saving the answer.
    let died: () => void = () => {};
    const dead = new Promise<void>((resolve) => {
      died = resolve;
    });
    sunat.issue = async (payload) => {
      await issueFile(payload);
      died();
      return new Promise(() => {});
    };
    void dispatch(id);
    await dead;
    sunat.issue = issueFile;
    expect((await sendingOf(id)).status).toBe("sending");
    // Another message leaves it alone; the same one comes back when the time of that worker is over.
    expect(await dispatch(id)).toBeNull();
    expect((await dispatch(id, { redelivered: true }))?.getTime()).toBe(now().getTime() + 5 * MINUTE);
    pass(5);
    expect(await follow(id)).toMatchObject({ status: "accepted", calls: ["send:null", "lookup:accepted"] });
  });

  it("an answer that comes too late is kept, and changes nothing", async () => {
    const { sunat, issue, dispatch, pass, sendingOf } = await setUp();
    const id = await issue();
    const issueFile = sunat.issue.bind(sunat);
    let answer: () => void = () => {};
    let arrived: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    sunat.issue = async (payload) => {
      const outcome = await issueFile(payload);
      arrived();
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return outcome;
    };
    const slow = dispatch(id);
    await waiting;
    pass(6);
    await dispatch(id);
    answer();
    expect(await slow).toBeNull();
    const { status, attempts } = await sendingOf(id);
    expect(status).toBe("accepted");
    expect(attempts.map(({ outcome }) => outcome)).toEqual(["accepted", "accepted"]);
  });

  it("the answer is saved even if the database fails for a moment", async () => {
    const { tenantId, issue, dispatch, sendingOf } = await setUp();
    const id = await issue();
    const transaction = db.transaction.bind(db);
    let calls = 0;
    const flaky = Object.assign(Object.create(db), {
      transaction: (...args: Parameters<typeof transaction>) =>
        // The first one takes the document; the second one saves the answer.
        ++calls === 2 ? Promise.reject(new Error("Connection terminated")) : transaction(...args),
    });
    const at = await dispatchJob(
      flaky,
      env,
      { tenantId, documentId: id },
      {
        provider: new FakeProvider(),
        now: () => new Date(Date.now() + MINUTE),
      },
    );
    expect([at, calls]).toEqual([null, 3]);
    expect(await sendingOf(id)).toMatchObject({ status: "accepted", attempts: [{ hasReceipt: true }] });
    expect(await dispatch(id)).toBeNull();
  });

  it("a call that breaks is an answer that we do not know", async () => {
    const { sunat, issue, follow } = await setUp();
    sunat.issue = async () => {
      throw new Error("boom");
    };
    expect(await follow(await issue())).toMatchObject({ status: "unknown", calls: ["send:unknown"] });
  });
});

describe("a blocked account", () => {
  it("stops the whole business once, and a person resumes it", async () => {
    const { tenantId, as, sunat, issue, dispatch, follow, now } = await setUp();
    const other = await setUp();
    const [first, second] = [await issue(), await issue()];
    sunat.next("account_blocked");
    expect(await follow(first)).toMatchObject({ at: null, status: "pending" });
    expect(await follow(second)).toMatchObject({ at: null, status: "pending", calls: [] });
    expect(await getSending(db, tenantId)).toMatchObject({
      pause: { issues: [{ code: expect.any(String) }] },
      unresolved: { pending: 2 },
    });
    await expect(as((w) => retryDocument(w, first))).rejects.toMatchObject({ status: 409 });
    expect((await findOverdue(db, new Date(now().getTime() + 60 * MINUTE))).map((job) => job.tenantId)).not.toContain(
      tenantId,
    );
    // Others go on.
    expect((await other.follow(await other.issue())).status).toBe("accepted");

    const jobs = await as(resumeSending);
    expect(jobs.map((job) => "documentId" in job && job.documentId).sort()).toEqual([first, second].sort());
    for (const job of jobs) if ("documentId" in job) await dispatch(job.documentId);
    expect(await getSending(db, tenantId)).toMatchObject({ pause: null, unresolved: {} });
    await expect(as(resumeSending)).rejects.toMatchObject({ status: 409 });
  });

  it("two documents that find it at once leave one pause", async () => {
    const { tenantId, sunat, issue, dispatch } = await setUp();
    const ids = [await issue(), await issue(), await issue()];
    sunat.next("account_blocked", "account_blocked", "account_blocked");
    await Promise.all(ids.map((id) => dispatch(id)));
    expect(await db.$count(sunatPause, eq(sunatPause.tenantId, tenantId))).toBe(1);
  });

  it("wakes also one whose worker died, and lets a person retry it", async () => {
    const { as, issue } = await setUp();
    const id = await issue();
    const leave = (minutes: number) =>
      db
        .update(salesDocument)
        .set({ status: "sending", sendNextAt: new Date(Date.now() + minutes * MINUTE) })
        .where(eq(salesDocument.id, id));
    await leave(3);
    expect(await as(wakeDocuments)).toEqual([]);
    await expect(as((w) => retryDocument(w, id))).rejects.toMatchObject({ status: 409 });
    await leave(-1);
    expect(await as((w) => retryDocument(w, id))).toMatchObject({ documentId: id });
    await leave(-1);
    expect(await as(wakeDocuments)).toHaveLength(1);
  });

  it("an answer about an account that was already replaced stops nothing", async () => {
    const { tenantId, as, sunat, issue, follow } = await setUp();
    await saveAccount(as);
    const id = await issue();
    const issueFile = sunat.issue.bind(sunat);
    sunat.issue = async (payload) => {
      // The owner saves another one while the call waits.
      await saveAccount(as);
      return issueFile(payload);
    };
    sunat.next("account_blocked");
    expect(await follow(id)).toMatchObject({ at: expect.any(Date), status: "pending" });
    expect((await getSending(db, tenantId)).pause).toBeNull();
  });

  it("a boleta without answer goes again signed with the new certificate", async () => {
    const { as, sunat, issue, dispatch, pass, follow, filesOf, sendingOf } = await setUp();
    sunat.next("timeout_after_accepting");
    const id = await issue("boleta");
    await dispatch(id);
    await saveAccount(as);
    pass(5);
    expect(await follow(id)).toMatchObject({
      status: "accepted",
      calls: ["send:unknown", "send:already_registered"],
    });
    const files = await filesOf(id);
    expect(files.map(({ accountId }) => accountId !== null)).toEqual([false, true]);
    // The printed document needs the one SUNAT has.
    expect((await sendingOf(id)).hash).toBe(files[0]?.hash);
  });

  it("a rejection caused by the certificate also stops it", async () => {
    const { tenantId, sunat, issue, follow } = await setUp();
    sunat.next("bad_certificate");
    expect((await follow(await issue())).status).toBe("rejected");
    expect((await getSending(db, tenantId)).pause).not.toBeNull();
  });
});

describe("a business that cannot send", () => {
  it("waits without losing its place, and production without its secret sends nothing", async () => {
    const { tenantId, issue, sendingOf } = await setUp();
    const documentId = await issue();
    const production = { ...env, ERP_ENV: "production" };
    const later = () => new Date(Date.now() + MINUTE);
    expect(await dispatchJob(db, production, { tenantId, documentId }, { now: later })).toBeNull();
    const { status, attempts, nextTryAt } = await sendingOf(documentId);
    expect([status, attempts]).toEqual(["pending", []]);
    const overdue = await findOverdue(db, new Date(Date.parse(nextTryAt ?? "") + 3 * MINUTE), 100_000);
    expect(overdue).toContainEqual({ tenantId, documentId });
  });
});

describe("what is left behind", () => {
  it("one whose worker died in a business that cannot send can be tried again", async () => {
    const { tenantId, as, issue, sendingOf } = await setUp();
    const documentId = await issue();
    const sendNextAt = new Date(Date.now() - MINUTE);
    await db.update(salesDocument).set({ status: "sending", sendNextAt }).where(eq(salesDocument.id, documentId));
    await dispatchJob(db, { ...env, ERP_ENV: "production" }, { tenantId, documentId });
    expect((await sendingOf(documentId)).status).toBe("unknown");
    expect(await as(wakeDocuments)).toEqual([{ tenantId, documentId }]);
  });

  it("a certificate saved while a worker was starting is used at once", async () => {
    const { tenantId, as, issue } = await setUp();
    const id = await issue();
    const production = { ...env, ERP_ENV: "production" } as typeof env;
    // The owner's save commits right after the worker found no account.
    const racing = new Proxy(db, {
      get: (target, key) => {
        const value = Reflect.get(target, key);
        if (key !== "transaction") return typeof value === "function" ? value.bind(target) : value;
        return async (...args: Parameters<typeof db.transaction>) => {
          if ((await db.$count(sunatAccount, eq(sunatAccount.tenantId, tenantId))) === 0) await saveAccount(as);
          return target.transaction(...args);
        };
      },
    });
    const now = new Date(Date.now() + MINUTE);
    expect(await dispatchJob(racing, production, { tenantId, documentId: id }, { now: () => now })).toEqual(now);
  });

  it("a message of a document that does not exist is dropped", async () => {
    const { dispatch } = await setUp();
    expect(await dispatch(randomUUID())).toBeNull();
  });

  it("the history has every change of state", async () => {
    const { tenantId, sunat, issue, follow } = await setUp();
    sunat.next("timeout_after_accepting");
    await follow(await issue(), 2);
    const entries = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, "sales_document.sent")))
      .orderBy(asc(auditLog.id));
    expect(entries.map(({ before, after }) => [before, after])).toMatchObject([
      [{ status: "pending" }, { status: "unknown" }],
      [{ status: "unknown" }, { status: "accepted" }],
    ]);
  });
});

describe("a person tries again", () => {
  it("one that needed a correction gets a new file with the same number", async () => {
    const { as, sunat, issue, follow, pass, filesOf } = await setUp();
    sunat.next("invalid");
    const id = await issue();
    await follow(id);
    await as((w) => retryDocument(w, id));
    pass(1);
    expect((await follow(id)).status).toBe("accepted");
    const files = await filesOf(id);
    expect(files).toHaveLength(2);
    expect(new Set(files.map(({ fileName }) => fileName)).size).toBe(1);
  });

  it("not one that is settled", async () => {
    const { as, issue, follow } = await setUp();
    const id = await issue();
    await follow(id);
    await expect(as((w) => retryDocument(w, id))).rejects.toMatchObject({ status: 409 });
    await expect(as((w) => retryDocument(w, randomUUID()))).rejects.toMatchObject({ status: 404 });
  });
});

describe("the owner closes one by hand", () => {
  const DAY = 24 * 60;
  async function setUpToClose() {
    const tenant = await setUp();
    const { as, now } = tenant;
    const close = (id: string, how: CloseDocumentRequest["as"], checkedInSunat = false) =>
      as((w) =>
        closeDocument(w, id, { as: how, reason: "El cliente desistió", checkedInSunat, goods: "returned" }, now()),
      );
    const refused = (id: string, how: CloseDocumentRequest["as"], message: string, checkedInSunat = false) =>
      expect(close(id, how, checkedInSunat)).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining(message),
      });
    return { ...tenant, close, refused };
  }

  it("cancelled before anyone sent it: it never goes out, and the history says why", async () => {
    const { tenantId, issue, close, follow, sendingOf, refused } = await setUpToClose();
    const id = await issue();
    await close(id, "cancelled");
    expect(await follow(id)).toEqual({ at: null, status: "cancelled", calls: [] });
    expect((await sendingOf(id)).nextTryAt).toBeNull();
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, "sales_document.closed")));
    expect(entry).toMatchObject({
      userId: expect.any(String),
      before: { status: "pending" },
      after: { document: "F001-1", status: "cancelled", reason: "El cliente desistió", checkedInSunat: false },
    });
    await refused(id, "cancelled", "ya no se puede cerrar");
  });

  it.each([
    ["factura", 3],
    ["boleta", 5],
  ] as const)("a %s expires only after its %i days", async (type, days) => {
    const { sunat, issue, follow, pass, close, refused, sendingOf } = await setUpToClose();
    sunat.next("invalid");
    const id = await issue(type);
    expect((await follow(id)).status).toBe("needs_fix");
    // Its clock starts a minute ahead.
    pass(days * DAY - 1);
    await refused(id, "expired", "todavía se puede enviar");
    pass(DAY + 1);
    await close(id, "expired");
    expect((await sendingOf(id)).status).toBe("expired");
  });

  it("one that SUNAT may have waits for its last day, and for someone to look it up", async () => {
    const { sunat, issue, follow, pass, close, refused, sendingOf } = await setUpToClose();
    sunat.next("timeout_before_arriving");
    const id = await issue("boleta");
    expect((await follow(id)).status).toBe("unknown");
    await refused(id, "cancelled", "SUNAT puede tener este comprobante", true);
    await refused(id, "superseded", "todavía espera a SUNAT", true);
    pass(6 * DAY);
    await refused(id, "cancelled", "portal de SUNAT");
    await refused(id, "expired", "portal de SUNAT");
    await close(id, "expired", true);
    expect((await sendingOf(id)).status).toBe("expired");
  });

  it("one that SUNAT said it does not have can be cancelled at once", async () => {
    const { sunat, issue, follow, close, refused, sendingOf } = await setUpToClose();
    sunat.next("timeout_before_arriving", "unavailable");
    const id = await issue();
    // The lookup five minutes later does not find it.
    expect((await follow(id, 3)).calls).toContain("lookup:not_found");
    await refused(id, "accepted", "en conflicto");
    await close(id, "cancelled");
    expect((await sendingOf(id)).status).toBe("cancelled");
  });

  it("not while a worker waits for SUNAT", async () => {
    const { sunat, issue, dispatch, refused, sendingOf } = await setUpToClose();
    const id = await issue();
    const send = sunat.issue.bind(sunat);
    sunat.issue = async (payload) => {
      await refused(id, "cancelled", "Intenta en unos minutos");
      return send(payload);
    };
    await dispatch(id);
    expect((await sendingOf(id)).status).toBe("accepted");
    await refused(id, "cancelled", "ya no se puede cerrar");
  });

  it("one that SUNAT said it has is a conflict, even if nobody could look it up yet", async () => {
    const { sunat, issue, follow, pass, close, refused, sendingOf } = await setUpToClose();
    sunat.next("conflict");
    sunat.nextStatus({ kind: "unknown", issues: [] });
    const id = await issue();
    expect((await follow(id)).status).toBe("unknown");
    pass(6 * DAY);
    await refused(id, "cancelled", "SUNAT ya tiene un comprobante", true);
    await close(id, "superseded", true);
    expect((await sendingOf(id)).status).toBe("superseded");
  });

  it("one that SUNAT has as voided is never accepted", async () => {
    const { sunat, issue, follow, refused } = await setUpToClose();
    sunat.next("conflict");
    sunat.nextStatus({ kind: "voided" });
    const id = await issue();
    expect((await follow(id)).status).toBe("conflict");
    await refused(id, "accepted", "rechazado o anulado", true);
  });

  it("a conflict is replaced, or confirmed as ours", async () => {
    const { sunat, issue, follow, close, refused, sendingOf } = await setUpToClose();
    sunat.next("conflict", "conflict");
    const [replaced, ours] = [await issue(), await issue()];
    for (const id of [replaced, ours]) expect((await follow(id)).status).toBe("conflict");
    await refused(replaced, "cancelled", "SUNAT ya tiene un comprobante");
    await refused(replaced, "superseded", "portal de SUNAT");
    await close(replaced, "superseded", true);
    await refused(ours, "accepted", "portal de SUNAT");
    await close(ours, "accepted", true);
    expect([(await sendingOf(replaced)).status, (await sendingOf(ours)).status]).toEqual(["superseded", "accepted"]);
  });
});

it("the history cannot be edited or deleted", async () => {
  const { tenantId, issue, follow } = await setUp();
  await follow(await issue());
  await expect(db.update(sunatFile).set({ xml: "x" }).where(eq(sunatFile.tenantId, tenantId))).rejects.toThrow();
  await expect(db.delete(sunatAnswer).where(eq(sunatAnswer.tenantId, tenantId))).rejects.toThrow();
  await expect(db.delete(salesDocument).where(eq(salesDocument.tenantId, tenantId))).rejects.toThrow();
});

it("the fake remembers across requests, one at a time", async () => {
  const { tenantId } = await createTenant(db);
  const store = fakeStore(db, tenantId);
  const befores = await Promise.all(
    Array.from({ length: 8 }, (_, n) => store.update("key", (before) => (before ? undefined : String(n + 1)))),
  );
  expect(befores.filter((before) => before === undefined)).toHaveLength(1);
});
