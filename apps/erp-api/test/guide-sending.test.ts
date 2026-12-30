import { schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { FakeScenario } from "../src/einvoicing/fake";
import { FakeProvider } from "../src/einvoicing/fake";
import { FakeGuideProvider } from "../src/einvoicing/fake-guide";
import { systemBranches } from "../src/lib/branch-access";
import type { SendJob } from "../src/lib/send-queue";
import { createBranch } from "../src/services/branches";
import { issueDespatchGuide } from "../src/services/despatch-guides";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { createParty } from "../src/services/parties";
import { units } from "../src/services/product-catalogs";
import { createProduct } from "../src/services/products";
import { issueSalesDocument } from "../src/services/sales-documents";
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
  return { tenantId, as, sunat, issue, sell, run, follow, sendingOf, pass, stock, filesOf, now };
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

  it("waits a few minutes for SUNAT, and forgets what is over in a week", async () => {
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
    expect(await statuses(8 * DAY)).toEqual(waiting);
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

  it("says apart whether the guides are being sent", async () => {
    const { tenantId, sunat, issue, follow } = await setUp();
    expect((await attention(tenantId)).sending).toBe("on");
    expect((await attention(tenantId, Date.now(), { ERP_ENV: "staging" })).sending).toBe("not_ready");
    sunat.next("account_blocked");
    await follow(await issue(), 1);
    expect((await attention(tenantId)).sending).toBe("paused");
  });
});
