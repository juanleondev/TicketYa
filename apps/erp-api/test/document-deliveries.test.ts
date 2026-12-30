import { afterEach, expect, it, vi } from "vitest";
import { FakeProvider } from "../src/einvoicing/fake";
import { createBranch } from "../src/services/branches";
import { addDelivery } from "../src/services/document-deliveries";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { issueSalesDocument } from "../src/services/sales-documents";
import { dispatchDocument } from "../src/services/sunat-sending";
import { createTenant, env, useDb, writeAs } from "./helpers";

const db = useDb();
afterEach(() => {
  vi.useRealTimers();
});

it("after the last day of SUNAT, only what it accepted is given to the customer", async () => {
  // Only the date: the database works with real timers.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-04T10:00:00-05:00") });
  const { tenantId } = await createTenant(db);
  const as = <T>(run: Parameters<typeof writeAs<T>>[2]) => writeAs(db, tenantId, run);
  await as(addInitialIgvRate);
  const branchId = (await as((w) => createBranch(w, { name: "Centro", establishmentCode: "0000" }))).id;
  const lines = [{ description: "Corte", quantity: "1", unitPrice: "118" }];
  const payment = { condition: "cash" as const, payments: [{ method: "cash" as const }] };
  const input = { branchId, type: "boleta" as const, customerId: null, currency: "PEN" as const, lines, payment };
  const issue = async () => (await as((w) => issueSalesDocument(w, input))).document.id;
  const [waiting, accepted] = [await issue(), await issue()];
  await dispatchDocument(db, env, { tenantId, documentId: accepted }, { provider: new FakeProvider() });
  const give = (id: string) => as((w) => addDelivery(w, id, { method: "a4" }));

  // The fifth day, until midnight in Lima.
  vi.setSystemTime(new Date("2027-01-09T23:59:00-05:00"));
  expect((await give(waiting)).method).toBe("a4");
  vi.setSystemTime(new Date("2027-01-10T00:00:00-05:00"));
  await expect(give(waiting)).rejects.toMatchObject({ status: 409 });
  expect((await give(accepted)).method).toBe("a4");
});
