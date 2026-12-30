import { randomUUID } from "node:crypto";
import { schema } from "@ticketya/erp-db";
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { FakeProvider, type FakeScenario } from "../src/einvoicing/fake";
import type { StatusOutcome } from "../src/einvoicing/provider";
import { systemBranches } from "../src/lib/branch-access";
import { createBranch } from "../src/services/branches";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { createParty } from "../src/services/parties";
import { issueSalesDocument } from "../src/services/sales-documents";
import {
  dispatchDocument,
  fakeStore,
  findOverdue,
  getDocumentSending,
  getSending,
  resumeSending,
  retryDocument,
} from "../src/services/sunat-sending";
import { createTenant, env, useDb, writeAs } from "./helpers";

const { auditLog, salesDocument, sunatAnswer, sunatFile, sunatPause } = schema;
const db = useDb();
const MINUTE = 60_000;

/** A business with a clock of its own and a fake SUNAT that is told what to answer. */
async function setUp() {
  const { tenantId } = await createTenant(db);
  const as = <T>(run: Parameters<typeof writeAs<T>>[2]) => writeAs(db, tenantId, run);
  await as(addInitialIgvRate);
  const branchId = (await as((w) => createBranch(w, { name: "Centro", establishmentCode: "0000" }))).id;
  const customer = await as((w) =>
    createParty(w, ["owner"], { docType: "ruc", docNumber: "20999999027", name: "Cliente S.A.", isCustomer: true }),
  );
  const sunat = new FakeProvider();
  let clock = Date.now() + MINUTE;
  const issue = async (type: "factura" | "boleta" = "factura", text = "Corte") => {
    const lines = [{ description: text, quantity: "1", unitPrice: "118" }];
    const customerId = type === "factura" ? customer.id : null;
    const input = { branchId, type, customerId, currency: "PEN" as const, lines };
    return (await as((w) => issueSalesDocument(w, input))).document.id;
  };
  const dispatch = (documentId: string, more = {}) =>
    dispatchDocument(db, env, { tenantId, documentId }, { provider: sunat, now: () => new Date(clock), ...more });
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
    expect(jobs.map(({ documentId }) => documentId).sort()).toEqual([first, second].sort());
    for (const { documentId } of jobs) await dispatch(documentId);
    expect(await getSending(db, tenantId)).toEqual({ pause: null, unresolved: {} });
    await expect(as(resumeSending)).rejects.toMatchObject({ status: 409 });
  });

  it("two documents that find it at once leave one pause", async () => {
    const { tenantId, sunat, issue, dispatch } = await setUp();
    const ids = [await issue(), await issue(), await issue()];
    sunat.next("account_blocked", "account_blocked", "account_blocked");
    await Promise.all(ids.map((id) => dispatch(id)));
    expect(await db.$count(sunatPause, eq(sunatPause.tenantId, tenantId))).toBe(1);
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
    expect(await dispatchDocument(db, production, { tenantId, documentId }, { now: later })).toBeNull();
    const { status, attempts, nextTryAt } = await sendingOf(documentId);
    expect([status, attempts]).toEqual(["pending", []]);
    const overdue = await findOverdue(db, new Date(Date.parse(nextTryAt ?? "") + 3 * MINUTE), 100_000);
    expect(overdue).toContainEqual({ tenantId, documentId });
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
