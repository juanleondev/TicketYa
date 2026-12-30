import { schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { FakeScenario } from "../src/einvoicing/fake";
import { FakeProvider } from "../src/einvoicing/fake";
import { FakeGuideProvider } from "../src/einvoicing/fake-guide";
import { systemBranches } from "../src/lib/branch-access";
import type { SendJob } from "../src/lib/send-queue";
import type { CloseGuideRequest } from "../src/schemas/despatch-guides";
import { createBranch } from "../src/services/branches";
import { closeGuide } from "../src/services/close-guide";
import { issueDespatchGuide } from "../src/services/despatch-guides";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { createParty } from "../src/services/parties";
import { units } from "../src/services/product-catalogs";
import { createProduct } from "../src/services/products";
import { defaultWarehouse, issueSalesDocument } from "../src/services/sales-documents";
import { saveCountLines, startCount } from "../src/services/stock-counts";
import { listSunatAttention } from "../src/services/sunat-attention";
import { saveSunatGuideAccount } from "../src/services/sunat-guide-account";
import {
  dispatchJob,
  findOverdue,
  getGuideReceipt,
  getGuideSending,
  getSending,
  getSentGuide,
  resumeSending,
  retryGuide,
  wakeGuides,
} from "../src/services/sunat-sending";
import { createTenant, env, useDb, writeAs } from "./helpers";

const { auditLog, despatchGuide, stockBalance, sunatAlert, sunatFile } = schema;
const db = useDb();
const MINUTE = 60_000;

/** Guides of 2 nails, a clock and a fake SUNAT that is told what to answer. */
async function setUp() {
  const { tenantId } = await createTenant(db);
  const as = <T>(run: Parameters<typeof writeAs<T>>[2]) => writeAs(db, tenantId, run);
  await as(addInitialIgvRate);
  const place = { address: "Av. Principal 100", ubigeo: "150101" };
  const { id: branchId } = await as((w) => createBranch(w, { name: "Centro", establishmentCode: "0000", ...place }));
  const unit = await as((w) => units.create(w, { name: "Unidad", sunatCode: "NIU" }));
  const nail = (await as((w) => createProduct(w, ["owner"], { name: "Clavo", unitId: unit.id }))).id;
  const { id: recipientId } = await as((w) =>
    createParty(w, ["owner"], { docType: "ruc", docNumber: "20999999027", name: "Cliente S.A.", isCustomer: true }),
  );
  const sunat = new FakeGuideProvider();
  let clock = Date.now() + MINUTE;
  const now = () => new Date(clock);
  const issue = async () => {
    const { guide } = await as((w) =>
      issueDespatchGuide(w, ["owner"], {
        branchId,
        recipientId,
        reason: { kind: "sale", movesStock: true },
        transportDate: toLimaDateString(new Date()),
        transport: { kind: "private_light" },
        grossWeight: { value: "10", unit: "KGM" },
        packages: 1,
        destination: { address: "Jr. Obra 5", ubigeo: "150102" },
        lines: [{ productId: nail, quantity: "2" }],
      }),
    );
    return guide.id;
  };
  const sell = async () => {
    const lines = [{ description: "Corte", quantity: "1", unitPrice: "118" }];
    const payment = { condition: "cash" as const, payments: [{ method: "cash" as const }] };
    const sale = {
      branchId,
      type: "factura" as const,
      customerId: recipientId,
      currency: "PEN" as const,
      lines,
      payment,
    };
    return (await as((w) => issueSalesDocument(w, sale))).document.id;
  };
  const run = (job: SendJob, more = {}) =>
    dispatchJob(db, env, job, { provider: new FakeProvider(), guideProvider: sunat, now, ...more });
  const sendingOf = (id: string) => getGuideSending(db, tenantId, systemBranches(), id);
  /** Goes to when it asked to be called again, like the queue does. */
  const follow = async (guideId: string, runs = 5) => {
    let at: Date | null = null;
    for (let n = 0; n < runs; n++) {
      at = await run({ tenantId, guideId });
      if (!at) break;
      clock = Math.max(clock, at.getTime());
    }
    const { status, attempts } = await sendingOf(guideId);
    return { status, calls: attempts.map(({ kind, outcome }) => `${kind}:${outcome}`) };
  };
  const pass = (days: number) => {
    clock += days * 24 * 60 * MINUTE;
  };
  const stock = async () => {
    const [row] = await db.select().from(stockBalance).where(eq(stockBalance.productId, nail));
    return row?.quantity;
  };
  const filesOf = (id: string) => db.select().from(sunatFile).where(eq(sunatFile.guideId, id));
  return { tenantId, branchId, nail, as, sunat, issue, sell, run, follow, sendingOf, pass, stock, filesOf, now };
}

describe("each answer of SUNAT", () => {
  it.each<[FakeScenario, string, string[], number]>([
    ["accepted", "accepted", ["send:processing", "lookup:accepted"], 1],
    ["processing", "accepted", ["send:processing", "lookup:processing", "lookup:accepted"], 1],
    ["rejected", "rejected", ["send:processing", "lookup:rejected"], 1],
    ["invalid", "needs_fix", ["send:processing", "lookup:not_reported"], 1],
    ["conflict", "conflict", ["send:processing", "lookup:already_registered"], 1],
    ["unavailable", "accepted", ["send:not_reported", "send:processing", "lookup:accepted"], 1],
    ["timeout_before_arriving", "accepted", ["send:unknown", "send:processing", "lookup:accepted"], 1],
    ["timeout_after_accepting", "accepted", ["send:unknown", "send:processing", "lookup:already_registered"], 1],
  ])("%s ends as %s, and moves no stock", async (scenario, status, calls, files) => {
    const { sunat, issue, follow, stock, filesOf } = await setUp();
    sunat.next(scenario);
    const id = await issue();
    expect(await follow(id)).toEqual({ status, calls });
    expect(await filesOf(id)).toHaveLength(files);
    expect(await stock()).toBe("-2.0000");
  });
});

it("keeps the file, SUNAT's answer and the history, and leaves no alert of a sales document", async () => {
  const { tenantId, issue, follow, sendingOf } = await setUp();
  const id = await issue();
  await expect(getSentGuide(db, tenantId, systemBranches(), id)).rejects.toMatchObject({ status: 404 });
  await expect(getGuideReceipt(db, tenantId, systemBranches(), id)).rejects.toMatchObject({ status: 404 });
  await follow(id);
  const { fileName, data } = await getSentGuide(db, tenantId, systemBranches(), id);
  expect(fileName).toBe("20999999991-09-T001-1.xml");
  expect(new TextDecoder().decode(data)).toContain("<DespatchAdvice");
  expect((await getGuideReceipt(db, tenantId, systemBranches(), id)).data.subarray(0, 2)).toEqual(
    new Uint8Array([0x50, 0x4b]),
  );
  expect(await sendingOf(id)).toMatchObject({ nextTryAt: null, files: { xml: true, cdr: true }, paused: false });
  const history = await db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, "despatch_guide.sent")))
    .orderBy(asc(auditLog.id));
  expect(history.at(-1)).toMatchObject({ entityId: id, userId: null, after: { status: "accepted" } });
  expect(await db.select().from(sunatAlert).where(eq(sunatAlert.tenantId, tenantId))).toEqual([]);
});

it("several workers at once send it only once", async () => {
  const { issue, follow, sendingOf } = await setUp();
  const id = await issue();
  await Promise.all([follow(id), follow(id), follow(id)]);
  expect((await sendingOf(id)).attempts.map(({ kind }) => kind)).toEqual(["send", "lookup"]);
});

describe("after its last day", () => {
  it("is not sent, and another one can be issued", async () => {
    const { issue, follow, pass, sendingOf, as } = await setUp();
    const id = await issue();
    pass(2);
    expect(await follow(id)).toEqual({ status: "expired", calls: ["send:late"] });
    expect((await sendingOf(id)).nextTryAt).toBeNull();
    await expect(as((w) => retryGuide(w, id))).rejects.toMatchObject({ status: 409 });
  });
  it("unless SUNAT may have it: only sending it again tells", async () => {
    const { sunat, issue, follow, pass } = await setUp();
    sunat.next("timeout_after_accepting");
    const id = await issue();
    await follow(id, 1);
    pass(2);
    expect((await follow(id)).status).toBe("accepted");
  });
});

describe("the pause of the guides", () => {
  it("does not stop the facturas, nor theirs the guides", async () => {
    const { tenantId, as, sunat, issue, sell, run, follow, sendingOf, now } = await setUp();
    sunat.next("account_blocked");
    const [first, second] = [await issue(), await issue()];
    expect(await follow(first)).toEqual({ status: "pending", calls: ["send:account_blocked"] });
    expect(await follow(second)).toEqual({ status: "pending", calls: [] });
    expect(await sendingOf(second)).toMatchObject({ paused: true, nextTryAt: null });
    await expect(as((w) => retryGuide(w, second))).rejects.toMatchObject({ status: 409 });
    expect(await findOverdue(db, new Date(now().getTime() + 60 * MINUTE))).not.toContainEqual(
      expect.objectContaining({ tenantId, guideId: second }),
    );
    expect(await getSending(db, tenantId)).toMatchObject({
      pause: null,
      guides: { pause: { issues: [{ code: expect.any(String) }] }, unresolved: { pending: 2 } },
    });

    const blocked = new FakeProvider();
    blocked.next("account_blocked");
    const [paid, waiting] = [await sell(), await sell()];
    await run({ tenantId, documentId: paid }, { provider: blocked });
    expect((await getSending(db, tenantId)).pause).not.toBeNull();

    const jobs = await as((w) => resumeSending(w, "guides"));
    expect(jobs.map((job) => "guideId" in job && job.guideId).sort()).toEqual([first, second].sort());
    expect((await follow(first)).status).toBe("accepted");
    // Those of the facturas are still stopped.
    expect(await run({ tenantId, documentId: waiting })).toBeNull();
    await expect(as((w) => resumeSending(w, "guides"))).rejects.toMatchObject({ status: 409 });
    expect((await getSending(db, tenantId)).unresolved).toEqual({ pending: 2 });
  });

  it("is not for credentials that the owner replaced meanwhile", async () => {
    const { tenantId, as, sunat, issue, run, follow, pass } = await setUp();
    const id = await issue();
    const send = sunat.send.bind(sunat);
    sunat.next("account_blocked");
    sunat.send = async (payload) => {
      await as((w) => saveSunatGuideAccount(w, env, { clientId: "nuevo", clientSecret: "secreto" }));
      sunat.send = send;
      return send(payload);
    };
    expect(await run({ tenantId, guideId: id })).not.toBeNull();
    expect((await getSending(db, tenantId)).guides.pause).toBeNull();
    pass(0.01);
    expect((await follow(id)).status).toBe("accepted");
  });
});

it("credentials saved while a worker was starting are used at once", async () => {
  const { tenantId, as, issue } = await setUp();
  const guideId = await issue();
  let saved = false;
  // The owner's save commits right after the worker found none.
  const racing = new Proxy(db, {
    get: (target, key) => {
      const value = Reflect.get(target, key);
      if (key !== "transaction") return typeof value === "function" ? value.bind(target) : value;
      return async (...args: Parameters<typeof db.transaction>) => {
        if (!saved) {
          saved = true;
          await as((w) => saveSunatGuideAccount(w, env, { clientId: "nuevo", clientSecret: "secreto" }));
        }
        return target.transaction(...args);
      };
    },
  });
  const now = new Date(Date.now() + MINUTE);
  const production = { ...env, ERP_ENV: "production" } as typeof env;
  expect(await dispatchJob(racing, production, { tenantId, guideId }, { now: () => now })).toEqual(now);
});

it("a ticket still in process is asked for soon, however long SUNAT was down before", async () => {
  const { tenantId, sunat, issue, run, now, pass } = await setUp();
  const guideId = await issue();
  sunat.next("unavailable", "unavailable", "unavailable", "processing");
  for (let n = 0; n < 3; n++) {
    await run({ tenantId, guideId });
    pass(0.1);
  }
  const at = await run({ tenantId, guideId });
  expect((at?.getTime() ?? 0) - now().getTime()).toBe(MINUTE);
});

it("a guide whose message was lost is found, and new credentials wake all of them", async () => {
  const { tenantId, as, issue, now } = await setUp();
  const id = await issue();
  const later = new Date(now().getTime() + 10 * MINUTE);
  expect(await findOverdue(db, later)).toContainEqual({ tenantId, guideId: id });
  expect(await as(wakeGuides)).toEqual([{ tenantId, guideId: id }]);
});

it("without a service of guides nothing leaves, and it waits", async () => {
  const { tenantId, issue, sendingOf } = await setUp();
  const guideId = await issue();
  const staging = { ...env, ERP_ENV: "staging" as const };
  expect(await dispatchJob(db, staging, { tenantId, guideId })).toBeNull();
  expect(await sendingOf(guideId)).toMatchObject({ status: "pending", attempts: [], nextTryAt: expect.any(String) });
});

describe("the guides that need attention", () => {
  const DAY = 24 * 60 * MINUTE;
  const attention = async (tenantId: string, at = Date.now(), more = {}) =>
    (
      await listSunatAttention(
        db,
        { ...env, ...more },
        tenantId,
        systemBranches(),
        { page: 1, pageSize: 50 },
        new Date(at),
      )
    ).guides;

  it("waits a few minutes for SUNAT, and keeps what is over", async () => {
    const { tenantId, issue } = await setUp();
    const issuedAt = Date.now();
    for (const status of despatchGuide.status.enumValues) {
      await db
        .update(despatchGuide)
        .set({ status })
        .where(eq(despatchGuide.id, await issue()));
    }
    const statuses = async (after: number) =>
      (await attention(tenantId, issuedAt + after)).first.map(({ status }) => status).sort();
    const over = ["conflict", "expired", "needs_fix", "rejected"];
    const waiting = ["pending", "processing", "sending", "unknown"];
    expect(await statuses(4 * MINUTE)).toEqual(over);
    expect(await statuses(6 * MINUTE)).toEqual([...over, ...waiting].sort());
    expect(await statuses(60 * DAY)).toEqual([...over, ...waiting].sort());
  });

  it("has the newest first, with the last reason SUNAT gave and its own last day", async () => {
    const { tenantId, sunat, issue, follow } = await setUp();
    sunat.next("rejected");
    const old = await issue();
    await follow(old);
    const waiting = await issue();
    const { total, first } = await attention(tenantId, Date.now() + 10 * MINUTE);
    expect(total).toBe(2);
    expect(first.map(({ id }) => id)).toEqual([waiting, old]);
    expect(first[1]).toMatchObject({ status: "rejected", issues: [{ code: expect.any(String) }] });
    expect(first[0]).toMatchObject({ issues: [], lastDay: toLimaDateString(new Date(Date.now() + DAY)) });
  });

  it("forgets one that its owner closed, also as expired", async () => {
    const { tenantId, as, issue, follow, pass, now } = await setUp();
    const [first, second] = [await issue(), await issue()];
    pass(2);
    // The first one expired by itself, and the second when it was closed.
    expect((await follow(first)).status).toBe("expired");
    const request = { reason: "El camión no llegó a salir", checkedInSunat: true, goods: "never_left" } as const;
    const listed = async () => (await attention(tenantId, now().getTime())).first.map(({ id }) => id);
    expect(await listed()).toEqual([second, first]);
    await as((w) => closeGuide(w, second, { as: "expired", ...request }, now()));
    expect(await listed()).toEqual([first]);
    await as((w) => closeGuide(w, first, { as: "cancelled", ...request }, now()));
    expect(await listed()).toEqual([]);
  });

  it("says apart whether the guides are being sent", async () => {
    const { tenantId, sunat, issue, follow } = await setUp();
    expect((await attention(tenantId)).sending).toBe("on");
    expect((await attention(tenantId, Date.now(), { ERP_ENV: "staging" })).sending).toBe("not_ready");
    sunat.next("account_blocked");
    await follow(await issue(), 1);
    expect((await attention(tenantId)).sending).toBe("paused");
  });
});

describe("the owner closes one", () => {
  async function setUpToClose() {
    const tenant = await setUp();
    const { as, now, stock } = tenant;
    const close = (id: string, how: CloseGuideRequest["as"], more: Partial<CloseGuideRequest> = {}) =>
      as((w) =>
        closeGuide(
          w,
          id,
          { as: how, reason: "El camión no llegó a salir", checkedInSunat: true, goods: "returned", ...more },
          now(),
        ),
      );
    const refused = async (...args: Parameters<typeof close>) => {
      const before = await stock();
      const error = await close(...args).then(
        () => null,
        ({ status, message }: { status: number; message: string }) => ({ status, message }),
      );
      expect(await stock()).toBe(before);
      return error;
    };
    return { ...tenant, close, refused };
  }

  it("voided in SUNAT's portal: its goods come back once, and the history says why", async () => {
    const { tenantId, issue, follow, close, refused, stock } = await setUpToClose();
    const id = await issue();
    await follow(id);
    expect(await refused(id, "cancelled")).toMatchObject({ status: 409 });
    expect(await refused(id, "voided", { checkedInSunat: false })).toMatchObject({ status: 409 });
    expect(await refused(id, "voided", { goods: undefined })).toMatchObject({ status: 400 });
    expect(await refused(id, "voided", { reason: "Error" })).toMatchObject({ status: 400 });
    const both = await Promise.allSettled([close(id, "voided"), close(id, "voided")]);
    expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await stock()).toBe("0.0000");
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, "despatch_guide.voided")));
    expect(entry).toMatchObject({
      userId: expect.any(String),
      before: { status: "accepted" },
      after: { document: "T001-1", status: "voided", reason: "El camión no llegó a salir", goods: "returned" },
    });
  });

  it.each<[FakeScenario, string]>([
    ["rejected", "rejected"],
    ["invalid", "needs_fix"],
  ])("one that SUNAT did not take (%s) gives its goods back", async (scenario, status) => {
    const { sunat, issue, follow, close, refused, stock } = await setUpToClose();
    sunat.next(scenario);
    const id = await issue();
    expect((await follow(id)).status).toBe(status);
    for (const how of ["voided", "accepted", "expired"] as const) {
      expect(await refused(id, how)).toMatchObject({ status: 409 });
    }
    await close(id, "superseded", { checkedInSunat: false });
    expect(await stock()).toBe("0.0000");
    expect(await refused(id, "cancelled")).toMatchObject({ status: 409 });
  });

  it("one that nobody sent in time, with its goods still out", async () => {
    const { issue, follow, pass, close, stock } = await setUpToClose();
    const id = await issue();
    pass(2);
    expect((await follow(id)).status).toBe("expired");
    expect(await stock()).toBe("-2.0000");
    await close(id, "cancelled", { goods: "never_left" });
    expect(await stock()).toBe("0.0000");
  });

  it("one that SUNAT may have waits for its last day, and for someone to look it up", async () => {
    const { sunat, issue, follow, pass, close, refused, sendingOf } = await setUpToClose();
    sunat.next("timeout_before_arriving");
    const id = await issue();
    await follow(id, 1);
    expect(await refused(id, "cancelled")).toMatchObject({
      status: 409,
      message: expect.stringContaining("SUNAT puede tener esta guía"),
    });
    pass(2);
    expect(await refused(id, "expired", { checkedInSunat: false })).toMatchObject({ status: 409 });
    await close(id, "expired");
    expect(await sendingOf(id)).toMatchObject({ status: "expired", nextTryAt: null });
    expect((await follow(id)).calls).toEqual(["send:unknown"]);
    expect(await refused(id, "cancelled")).toMatchObject({
      status: 409,
      message: "Esta guía ya se cerró y sus productos ya volvieron al stock.",
    });
  });

  it("one whose ticket SUNAT has not finished waits a day more", async () => {
    const { sunat, tenantId, issue, run, pass, close, refused, stock } = await setUpToClose();
    const id = await issue();
    pass(1);
    sunat.next("processing");
    await run({ tenantId, guideId: id });
    pass(23 / 24);
    expect(await refused(id, "superseded")).toMatchObject({
      status: 409,
      message: "SUNAT todavía puede aceptar esta guía. Si en una hora no aparece en su portal, intenta otra vez.",
    });
    pass(2 / 24);
    await close(id, "superseded");
    expect(await stock()).toBe("0.0000");
  });

  it("with a count typed late, its goods are counted again", async () => {
    const { as, branchId, nail, issue, sunat, follow, close, stock } = await setUpToClose();
    sunat.next("rejected");
    const id = await issue();
    await follow(id);
    const warehouseId = await as((w) => defaultWarehouse(w, branchId));
    const count = await as((w) => startCount(w, { warehouseId, familyId: null, note: null }));
    const countedAt = new Date().toISOString();
    await close(id, "cancelled", { goods: "never_left" });
    expect(await stock()).toBe("0.0000");
    const lines = [{ productId: nail, quantity: "0", countedAt }];
    await expect(as((w) => saveCountLines(w, count.id, { lines }))).rejects.toMatchObject({ status: 409 });
  });

  it("a conflict is replaced, or confirmed as ours without moving stock", async () => {
    const { sunat, issue, follow, close, refused, sendingOf, stock } = await setUpToClose();
    sunat.next("conflict", "conflict");
    const [replaced, ours] = [await issue(), await issue()];
    for (const id of [replaced, ours]) expect((await follow(id)).status).toBe("conflict");
    expect(await refused(replaced, "cancelled")).toMatchObject({ status: 409 });
    expect(await refused(replaced, "superseded", { checkedInSunat: false })).toMatchObject({ status: 409 });
    await close(replaced, "superseded");
    expect(await stock()).toBe("-2.0000");
    await close(ours, "accepted", { goods: undefined });
    expect(await stock()).toBe("-2.0000");
    expect((await sendingOf(ours)).status).toBe("accepted");
  });

  it("not while a worker waits for SUNAT", async () => {
    const { sunat, issue, run, tenantId, refused, sendingOf } = await setUpToClose();
    const id = await issue();
    const send = sunat.send.bind(sunat);
    sunat.send = async (payload) => {
      expect(await refused(id, "cancelled")).toMatchObject({ message: expect.stringContaining("unos minutos") });
      return send(payload);
    };
    await run({ tenantId, guideId: id });
    expect((await sendingOf(id)).status).toBe("accepted");
  });

  it("the time when the goods came back is between the guide and now", async () => {
    const { issue, refused } = await setUpToClose();
    const id = await issue();
    for (const returnedAt of ["2020-01-01T00:00:00.000Z", new Date(Date.now() + 86_400_000).toISOString()]) {
      expect(await refused(id, "cancelled", { returnedAt })).toMatchObject({ status: 400 });
    }
  });
});
