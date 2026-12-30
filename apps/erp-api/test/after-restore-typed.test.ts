import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Database, schema } from "@ticketya/erp-db";
import { createTestDatabase } from "@ticketya/erp-db/testing";
import { toLimaDateString } from "@ticketya/shared";
import { asc, eq } from "drizzle-orm";
import type { Pool } from "pg";
import { expect, it } from "vitest";
import { numbersIn, raiseSeries } from "../scripts/after-restore/numbers";
import { readDocument } from "../scripts/after-restore/read-document";
import { filesIn, loadTyped } from "../scripts/after-restore/typed";
import { FakeProvider } from "../src/einvoicing/fake";
import { issueRequestSchema } from "../src/einvoicing/request";
import { readCertificate } from "../src/einvoicing/sunat/certificate";
import { sign } from "../src/einvoicing/sunat/sign";
import { buildDocument } from "../src/einvoicing/sunat/ubl";
import { createBranch } from "../src/services/branches";
import { issueCreditNote } from "../src/services/credit-notes";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { createParty } from "../src/services/parties";
import { units } from "../src/services/product-catalogs";
import { createProduct } from "../src/services/products";
import { issueRequestedDocuments } from "../src/services/register-sale-documents";
import { followDocuments } from "../src/services/register-sale-follow";
import { receiveSaleMessage } from "../src/services/register-sales";
import { issueSalesDocument } from "../src/services/sales-documents";
import { dispatchJob } from "../src/services/sunat-sending";
import { newPfx } from "./einvoicing/certificates";
import { createTenant, env, writeAs } from "./helpers";
import { setUpSales } from "./register-sale-data";
import { closing, command, commandWith, copyOf, open } from "./restore";

const { party, receivable, salesDocument, salesDocumentLine, stockBalance, sunatFile } = schema;
const day = (days: number) => toLimaDateString(new Date(Date.now() + days * 86_400_000));

/** Signs as the real one, because a file from SUNAT's portal has its signature. */
const certificate = readCertificate(newPfx("x"), "x");
class SigningProvider extends FakeProvider {
  override async prepare(request: Parameters<FakeProvider["prepare"]>[0]) {
    return sign(buildDocument(issueRequestSchema.parse(request)), certificate);
  }
}

/** As the queue does, until there is nothing to try again. SUNAT is the same for the lost database and for the new one. */
function sender(tenantId: string) {
  const provider = new SigningProvider();
  let now = Date.now() + 60_000;
  return async (on: Database, documentId: string) => {
    for (let n = 0; n < 6; n++) {
      const at = await dispatchJob(on, env, { tenantId, documentId }, { provider, now: () => new Date(now) });
      if (!at) return;
      now = Math.max(now, at.getTime());
    }
  };
}

/** The last one that was opened. */
async function endPool(db: Database) {
  await (db as unknown as { $client: Pool }).$client.end();
  closing.pop();
}

/** A business whose copy has one accepted boleta. Then it goes on working, and its database is lost. */
async function setUp() {
  const database = await createTestDatabase();
  closing.push(database.drop);
  let lost = open(database.url);
  const { tenantId } = await createTenant(lost);
  const as = <T>(run: Parameters<typeof writeAs<T>>[2]) => writeAs(lost, tenantId, run);
  await as(addInitialIgvRate);
  const { id: branchId } = await as((w) => createBranch(w, { name: "Centro", establishmentCode: "0000" }));
  const unit = await as((w) => units.create(w, { name: "Unidad", sunatCode: "NIU" }));
  const add = async (name: string, more: object = {}) =>
    (await as((w) => createProduct(w, ["owner"], { name, unitId: unit.id, ...more }))).id;
  const [drill, book] = [await add("Taladro", { sku: "TAL-1" }), await add("Libro", { igvType: "exempt" })];
  const customer = async (docNumber: string, name: string) =>
    (
      await as((w) =>
        createParty(w, ["owner"], {
          docType: "ruc",
          docNumber,
          name,
          isCustomer: true,
          paymentTermDays: 60,
          creditLimit: "9000",
        }),
      )
    ).id;
  const send = sender(tenantId);
  type Input = Parameters<typeof issueSalesDocument>[1];
  const issue = async (input: Partial<Input> & Pick<Input, "type" | "lines">) => {
    const cash = { condition: "cash" as const, payments: [{ method: "card" as const }] };
    const { document } = await as((w) =>
      issueSalesDocument(w, { branchId, customerId: null, currency: "PEN", payment: cash, ...input }),
    );
    await send(lost, document.id);
    return document;
  };
  const first = await issue({ type: "boleta", lines: [{ productId: drill, quantity: "3", unitPrice: "100" }] });
  // Copying needs nobody connected to it.
  await endPool(lost);
  const url = await copyOf(database.url);
  lost = open(database.url);
  /** The numbers first, as the guide says. */
  const typed = async (...args: string[]) => {
    const damaged = { ERP_DAMAGED_DATABASE_URL: database.url };
    writeFileSync(empty, '[{"success":true,"results":[]}]');
    await commandWith(damaged, url, "numbers", "--sales", empty, "--apply");
    return commandWith(damaged, url, "typed", ...args);
  };
  return { url, restored: open(url), lost: () => lost, as, add, drill, book, customer, send, issue, first, typed };
}
const folder = () => mkdtempSync(join(tmpdir(), "typed-"));
const empty = join(folder(), "sales.json");

const documentsOf = (db: Database) =>
  db.select().from(salesDocument).orderBy(asc(salesDocument.series), asc(salesDocument.number));
const find = async (db: Database, series: string) =>
  (await documentsOf(db)).filter((document) => document.series === series);

it("documents typed after the copy come back with their number, file, debt and stock", async () => {
  const { restored, lost, drill, customer, send, issue, first, typed, as } = await setUp();
  const customerId = await customer("20999999027", "Cliente S.A. & Hijos");
  const instalments = [
    { amount: "100", dueDate: day(20) },
    { amount: "136", dueDate: day(40) },
  ];
  await issue({
    type: "factura",
    customerId,
    lines: [
      { productId: drill, quantity: "2", unitPrice: "59" },
      { description: "Flete <local>", quantity: "1", unitPrice: "118" },
    ],
    payment: { condition: "credit", instalments },
  });
  await issue({ type: "boleta", lines: [{ productId: drill, quantity: "1.5", unitPrice: "33.333" }] });
  const note = await as((w) =>
    issueCreditNote(w, first.id, {
      ...{ reasonCode: "07", reason: "Devolvió uno", returnsGoods: true },
      lines: [{ position: 1, quantity: "1" }],
    }),
  );
  await send(lost(), note.document.id);

  const before = await typed();
  expect(before.output).toContain("3 of 3 documents would load. Nothing was changed.");
  expect(await documentsOf(restored)).toHaveLength(1);
  const { code, output } = await typed("--apply");
  expect(output).toContain("3 of 3 documents loaded.");
  expect(code).toBe(0);
  // Again: nothing left to do.
  expect((await typed("--apply")).output).toContain("0 of 0 documents loaded.");

  const amounts = (rows: Awaited<ReturnType<typeof documentsOf>>) =>
    rows.map((row) => {
      const { type, series, number, issueDate, total, igv, taxed, customerName, paymentCondition, reasonCode } = row;
      const second = Math.floor(row.issuedAt.getTime() / 1000);
      return { type, series, number, issueDate, total, igv, taxed, customerName, paymentCondition, reasonCode, second };
    });
  const both = [await documentsOf(lost()), await documentsOf(restored)].map(amounts);
  expect(both[1]).toEqual(both[0]);
  const debts = (db: Database) =>
    db
      .select({ amount: receivable.amount, paid: receivable.paid, due: receivable.dueDate })
      .from(receivable)
      .orderBy(asc(receivable.amount));
  expect(await debts(restored)).toEqual(await debts(lost()));
  // The credit note waits for SUNAT to bring its goods back.
  const [balance] = await restored.select().from(stockBalance).where(eq(stockBalance.productId, drill));
  expect(balance?.quantity).toBe("-6.5000");

  // SUNAT has them, with the same file.
  for (const { id, status } of await documentsOf(restored)) {
    if (status === "accepted") continue;
    expect(status).toBe("unknown");
    await send(restored, id);
  }
  expect((await documentsOf(restored)).map(({ status }) => status)).toEqual(Array(4).fill("accepted"));
  const hashes = async (db: Database) => (await db.select().from(sunatFile)).map(({ hash }) => hash).sort();
  expect(await hashes(restored)).toEqual(await hashes(lost()));
  const [after] = await restored.select().from(stockBalance).where(eq(stockBalance.productId, drill));
  const [real] = await lost().select().from(stockBalance).where(eq(stockBalance.productId, drill));
  expect(after?.quantity).toBe(real?.quantity);
});

it("from files, says what it cannot load and what it does not know", async () => {
  const { url, restored, lost, add, book, customer, issue, typed } = await setUp();
  // Created after the copy.
  const [saw, atlas] = [await add("Sierra", { sku: "SIE-9" }), await add("Atlas", { sku: "ATL", igvType: "exempt" })];
  const customerId = await customer("20999999027", "Cliente S.A.");
  const taxed = await issue({
    type: "boleta",
    customerId,
    lines: [{ productId: saw, quantity: "1", unitPrice: "50" }],
  });
  await issue({ type: "factura", customerId, lines: [{ productId: atlas, quantity: "1", unitPrice: "50" }] });
  await issue({ type: "boleta", lines: [{ productId: book, quantity: "2", unitPrice: "10" }] });
  await typed();
  const from = folder();
  for (const { fileName, xml } of await lost().select().from(sunatFile))
    writeFileSync(join(from, `${fileName}.xml`), xml);
  writeFileSync(join(from, "nota.xml"), "<hola/>");
  writeFileSync(join(from, "leeme.txt"), "x");
  const { code, output } = await command(url, "typed", "--files", from, "--apply");
  expect(code).toBe(2);
  expect(output).toContain("2 of 4 documents loaded.");
  expect(output).toContain("It lacks the digest of its signature");
  expect(output).toContain('Create the product ATL "Atlas" first: it has no IGV');
  expect(output).toContain("Product SIE-9 is missing: free text, no stock");
  expect((await find(restored, "B001")).map(({ number, total, igv }) => [number, total, igv])).toEqual([
    [1, "300.00", "45.76"],
    [taxed.number, "50.00", "7.63"],
    [3, "20.00", "0.00"],
  ]);
  expect(await find(restored, "F001")).toEqual([]);
  const lines = await restored.select().from(salesDocumentLine).where(eq(salesDocumentLine.description, "Sierra"));
  expect(lines).toMatchObject([{ productId: null, igvType: "taxed" }]);
  expect(await restored.select({ name: party.name }).from(party)).toEqual([{ name: "Cliente S.A." }]);
});

it("refuses a document whose IGV would be another", async () => {
  const { restored, lost, drill, issue, typed } = await setUp();
  await issue({ type: "boleta", lines: [{ productId: drill, quantity: "1", unitPrice: "118" }] });
  // Changed before that sale, and not in the copy.
  await restored.update(schema.product).set({ igvType: "exempt" }).where(eq(schema.product.id, drill));
  const { code, output } = await typed("--apply");
  expect(code).toBe(2);
  expect(output).toContain("It would be S/ 118.00 with S/ 0.00 of IGV, and it was 118.00 with 18.00.");
  expect(await documentsOf(restored)).toHaveLength(1);
  const [file] = await lost().select().from(sunatFile).orderBy(asc(sunatFile.id));
  expect(readDocument(file?.xml ?? "")).toMatchObject({ type: "boleta", series: "B001", number: 1, customer: null });
});

it("the document of a register sale that TicketYa did not know of waits for its sale", async () => {
  const database = await createTestDatabase();
  closing.push(database.drop);
  const before = open(database.url);
  const { tenantId, sale, drill, voidOf } = await setUpSales(before);
  await endPool(before);
  const [restored, lost] = [open(await copyOf(database.url)), open(database.url)];
  const message = sale([{ productId: drill, quantity: 2, unitPrice: 5900 }], { requestedDocument: "boleta" });
  const send = sender(tenantId);
  /** As the queue and the scheduled run do. */
  const work = async (on: Database, received: typeof message) => {
    await receiveSaleMessage(on, received);
    const jobs = [...(await issueRequestedDocuments(on, { tenantId })), ...(await followDocuments(on))];
    for (const job of jobs) if ("documentId" in job) await send(on, job.documentId);
  };
  await work(lost, message);
  await work(lost, voidOf(message));
  const names = async (on: Database) =>
    (await documentsOf(on)).map(({ series, number, status }) => `${series}-${number} ${status}`);
  expect(await names(lost)).toEqual(["B001-1 accepted", "BC01-1 accepted"]);

  await raiseSeries(restored, await numbersIn(lost), { skip: 1000, apply: true });
  const again = "Of a register sale, which gets it again";
  const run = async (apply: boolean) => loadTyped(restored, await filesIn(lost), { apply, kept: [] });
  for (const apply of [false, true]) {
    expect(await run(apply)).toMatchObject([
      { name: "B001-1", result: "loaded", note: again },
      { name: "BC01-1", result: "loaded", note: again },
    ]);
  }
  expect(await documentsOf(restored)).toEqual([]);
  // Its sale, and then its void, come again.
  await work(restored, message);
  expect(await names(restored)).toEqual(["B001-1 accepted"]);
  await work(restored, voidOf(message));
  expect(await names(restored)).toEqual(["B001-1 accepted", "BC01-1 accepted"]);
  await followDocuments(restored);
  const [balance] = await restored.select().from(stockBalance).where(eq(stockBalance.productId, drill));
  expect(balance?.quantity).toBe("0.0000");
  expect(await run(true)).toEqual([]);
});
