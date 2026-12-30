import { schema } from "@ticketya/erp-db";
import { and, asc, eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import { FakeProvider, type FakeScenario } from "../src/einvoicing/fake";
import { readCertificate } from "../src/einvoicing/sunat/certificate";
import { createBranch } from "../src/services/branches";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { createParty } from "../src/services/parties";
import { issueSalesDocument } from "../src/services/sales-documents";
import { hasUsableAccount, saveSunatAccount } from "../src/services/sunat-account";
import { recordAlerts } from "../src/services/sunat-alerts";
import { dispatchDocument } from "../src/services/sunat-sending";
import { newPfx } from "./einvoicing/certificates";
import { createTenant, env, useDb, writeAs } from "./helpers";

const { salesDocument, sunatAlert } = schema;
const db = useDb();
afterEach(() => {
  vi.useRealTimers();
});

async function setUp() {
  const { tenantId, company } = await createTenant(db);
  const as = <T>(run: Parameters<typeof writeAs<T>>[2]) => writeAs(db, tenantId, run);
  await as(addInitialIgvRate);
  const branchId = (await as((w) => createBranch(w, { name: "Centro", establishmentCode: "0000" }))).id;
  const customer = await as((w) =>
    createParty(w, ["owner"], { docType: "ruc", docNumber: "20999999027", name: "Cliente S.A.", isCustomer: true }),
  );
  const issue = async (type: "factura" | "boleta" = "factura") => {
    const lines = [{ description: "Corte", quantity: "1", unitPrice: "118" }];
    const payment = { condition: "cash" as const, payments: [{ method: "cash" as const }] };
    const customerId = type === "factura" ? customer.id : null;
    const input = { branchId, type, customerId, currency: "PEN" as const, lines, payment };
    return (await as((w) => issueSalesDocument(w, input))).document.id;
  };
  const sunat = new FakeProvider();
  const send = (documentId: string, scenario: FakeScenario) => {
    sunat.next(scenario);
    return dispatchDocument(db, env, { tenantId, documentId }, { provider: sunat });
  };
  const alerts = async (documentId: string) =>
    (
      await db
        .select({ reason: sunatAlert.reason })
        .from(sunatAlert)
        .where(and(eq(sunatAlert.tenantId, tenantId), eq(sunatAlert.documentId, documentId)))
        .orderBy(asc(sunatAlert.id))
    ).map(({ reason }) => reason);
  return { tenantId, company, as, issue, send, alerts };
}
/** What the scheduled runs do, at 7:00, 9:00 and 12:00 in Lima. */
async function runDay(day: string) {
  for (const time of ["07:00", "09:00", "12:00"]) await recordAlerts(db, new Date(`${day}T${time}:00-05:00`));
}

it("a factura of a Saturday that is never sent is flagged before its last day passes, once", async () => {
  // Only the date: the database works with real timers.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-02T19:30:00-05:00") });
  const { issue, alerts } = await setUp();
  const id = await issue();
  await recordAlerts(db, new Date("2027-01-02T20:00:00-05:00"));
  expect(await alerts(id)).toEqual([]);
  // On Sunday the store is closed. Its last day is Tuesday 5.
  await runDay("2027-01-03");
  expect(await alerts(id)).toEqual(["delayed"]);
  await runDay("2027-01-04");
  expect(await alerts(id)).toEqual(["delayed", "due_soon"]);
  await runDay("2027-01-05");
  expect(await alerts(id)).toEqual(["delayed", "due_soon"]);
  await runDay("2027-01-06");
  await runDay("2027-01-07");
  expect(await alerts(id)).toEqual(["delayed", "due_soon", "late"]);
});

it.each([
  ["rejected", "rejected"],
  ["invalid", "needs_fix"],
  ["conflict", "conflict"],
] as const)("%s: one alert with the answer, and no more from the scheduled runs", async (scenario, reason) => {
  const { issue, send, alerts } = await setUp();
  const id = await issue();
  await send(id, scenario);
  expect(await alerts(id)).toEqual([reason]);
  await recordAlerts(db, new Date());
  expect(await alerts(id)).toEqual([reason]);
});

it("nothing for one accepted, however late it is looked at, nor for one being tried in its first hour", async () => {
  const { issue, send, alerts } = await setUp();
  const [accepted, trying] = [await issue("boleta"), await issue("boleta")];
  await send(accepted, "accepted");
  await send(trying, "unavailable");
  await recordAlerts(db, new Date());
  expect([await alerts(accepted), await alerts(trying)]).toEqual([[], []]);
  await recordAlerts(db, new Date(Date.now() + 30 * 86_400_000));
  expect([await alerts(accepted), await alerts(trying)]).toEqual([[], ["late"]]);
});

it("two runs at once save it once", async () => {
  const { issue, alerts } = await setUp();
  const id = await issue();
  const later = new Date(Date.now() + 2 * 3_600_000);
  await Promise.all([1, 2, 3, 4].map(() => recordAlerts(db, later)));
  expect(await alerts(id)).toEqual(["delayed"]);
});

it("saves them all when there are more than fit in one part", async () => {
  const { tenantId, issue } = await setUp();
  const [row] = await db
    .select()
    .from(salesDocument)
    .where(eq(salesDocument.id, await issue()));
  if (!row) throw new Error("no document");
  const { id: _, number: __, ...copy } = row;
  await db.insert(salesDocument).values(Array.from({ length: 1000 }, (___, index) => ({ ...copy, number: index + 2 })));
  await recordAlerts(db, new Date(Date.now() + 2 * 3_600_000));
  expect(await db.$count(sunatAlert, eq(sunatAlert.tenantId, tenantId))).toBe(1001);
});

it("an account is usable until its certificate expires or the RUC changes", async () => {
  const { tenantId, company, as } = await setUp();
  expect(await hasUsableAccount(db, tenantId)).toBe(false);
  const opened = { ...readCertificate(newPfx("x"), "x"), rucs: [] };
  await as((w) => saveSunatAccount(w, env, { sol: { user: "USUARIO1", password: "clave" } }, opened));
  expect(await hasUsableAccount(db, tenantId)).toBe(true);
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(opened.validTo.getTime() + 1000) });
  expect(await hasUsableAccount(db, tenantId)).toBe(false);
  vi.useRealTimers();
  await db.update(schema.company).set({ ruc: "20999999983" }).where(eq(schema.company.id, company.id));
  expect(await hasUsableAccount(db, tenantId)).toBe(false);
});
