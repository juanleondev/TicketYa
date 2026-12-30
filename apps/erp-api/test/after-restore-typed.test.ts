import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Database, schema } from "@ticketya/erp-db";
import { createTestDatabase } from "@ticketya/erp-db/testing";
import { toLimaDateString } from "@ticketya/shared";
import { asc, eq, isNotNull } from "drizzle-orm";
import type { Pool } from "pg";
import { expect, it } from "vitest";
import { numbersIn, raiseSeries } from "../scripts/after-restore/numbers";
import { readDocument } from "../scripts/after-restore/read-document";
import { filesIn, loadTyped, type TypedFile } from "../scripts/after-restore/typed";
import { FakeProvider } from "../src/einvoicing/fake";
import { FakeGuideProvider } from "../src/einvoicing/fake-guide";
import { issueRequestSchema } from "../src/einvoicing/request";
import { readCertificate } from "../src/einvoicing/sunat/certificate";
import { sign } from "../src/einvoicing/sunat/sign";
import { buildDocument } from "../src/einvoicing/sunat/ubl";
import { systemBranches } from "../src/lib/branch-access";
import { createBranch } from "../src/services/branches";
import { issueCreditNote } from "../src/services/credit-notes";
import { issueDespatchGuide } from "../src/services/despatch-guides";
import { saveRate } from "../src/services/exchange-rates";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { createParty } from "../src/services/parties";
import { units } from "../src/services/product-catalogs";
import { createProduct, updateProduct } from "../src/services/products";
import { issueRequestedDocuments } from "../src/services/register-sale-documents";
import { followDocuments } from "../src/services/register-sale-follow";
import { receiveSaleMessage } from "../src/services/register-sales";
import { issueSalesDocument } from "../src/services/sales-documents";
import { requestVoid } from "../src/services/sales-voids";
import { dispatchJob, getSentFile } from "../src/services/sunat-sending";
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
function sender(tenantId: string, provider = new SigningProvider()) {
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

type Base = {
  lost: Database;
  tenantId: string;
  branchId: string;
  as: <T>(run: Parameters<typeof writeAs<T>>[2]) => Promise<T>;
  drill: string;
  customer: (docNumber: string, name: string) => Promise<string>;
};

/** A business whose copy has one accepted boleta. Then it goes on working, and its database is lost. */
async function setUp<T = undefined>(before?: (base: Base) => Promise<T>) {
  const database = await createTestDatabase();
  closing.push(database.drop);
  let lost = open(database.url);
  const { tenantId } = await createTenant(lost);
  const as = <T>(run: Parameters<typeof writeAs<T>>[2]) => writeAs(lost, tenantId, run);
  await as(addInitialIgvRate);
  const { id: branchId } = await as((w) =>
    createBranch(w, { name: "Centro", establishmentCode: "0000", address: "Av. 1", ubigeo: "150101" }),
  );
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
  const sunat = new SigningProvider();
  const send = sender(tenantId, sunat);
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
  const extra = await before?.({ lost, tenantId, branchId, as, drill, customer });
  // Copying needs nobody connected to it.
  await endPool(lost);
  const url = await copyOf(database.url);
  lost = open(database.url);
  const restored = open(url);
  /** As the command does, in this process. */
  const load = async (more: TypedFile[] = [], kept: string[] = []) => {
    await raiseSeries(restored, await numbersIn(lost), { skip: 0, apply: true });
    const { files, left } = await filesIn(lost, restored);
    return [...left, ...(await loadTyped(restored, [...files, ...more], { apply: true, kept }))];
  };
  /** The numbers first, as the guide says. */
  const typed = async (...args: string[]) => {
    const damaged = { ERP_DAMAGED_DATABASE_URL: database.url };
    writeFileSync(empty, '[{"success":true,"results":[]}]');
    await commandWith(damaged, url, "numbers", "--sales", empty, "--apply");
    return commandWith(damaged, url, "typed", ...args);
  };
  return {
    extra,
    sunat,
    tenantId,
    load,
    url,
    restored,
    lost: () => lost,
    as,
    add,
    drill,
    book,
    customer,
    send,
    issue,
    first,
    typed,
  };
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
  expect(output).toContain('"Atlas" (ATL) was sold as exempt: create the product first');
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
  expect(output).toContain('"Taladro" (TAL-1) was sold as taxed and here it is exempt: correct the product');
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
  const run = async (apply: boolean) => {
    const { files, left } = await filesIn(lost, restored);
    expect(left).toEqual([]);
    return loadTyped(restored, files, { apply, kept: [] });
  };
  for (const apply of [false, true]) {
    expect(await run(apply)).toMatchObject([
      { name: "20999999991-03-B001-1", result: "loaded", note: again },
      { name: "20999999991-07-BC01-1", result: "loaded", note: again },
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

it("takes out of the stock only what did not leave with a guide", async () => {
  const guideProvider = new FakeGuideProvider();
  const { restored, lost, extra, add, issue, load, drill } = await setUp(
    async ({ lost, tenantId, branchId, as, drill, customer }) => {
      const customerId = await customer("20999999027", "Cliente S.A.");
      const { guide } = await as((w) =>
        issueDespatchGuide(w, ["owner"], {
          ...{ branchId, recipientId: customerId, reason: { kind: "sale", movesStock: true } },
          transportDate: day(0),
          transport: { kind: "private_light" },
          ...{ grossWeight: { value: "10", unit: "KGM" }, packages: 1 },
          destination: { address: "Jr. Obra 5", ubigeo: "150102" },
          lines: [{ productId: drill, quantity: "4" }],
        }),
      );
      for (let now = Date.now(), n = 0; n < 6; n++) {
        const job = { tenantId, guideId: guide.id };
        const at = await dispatchJob(lost, env, job, { guideProvider, now: () => new Date(now) });
        if (!at) break;
        now = Math.max(now, at.getTime());
      }
      return { customerId, guideId: guide.id };
    },
  );
  const { customerId = "", guideId = "" } = extra ?? {};
  await issue({
    type: "factura",
    customerId,
    lines: [
      { productId: drill, quantity: "1", unitPrice: "90" },
      { guide: { id: guideId, position: 1 }, quantity: "4", unitPrice: "100", description: "Taladro" },
    ],
  });
  // An SKU that looks like the internal code of another product.
  const pipe = await add("Tubo", { sku: "1" });
  await issue({ type: "boleta", lines: [{ productId: pipe, quantity: "1", unitPrice: "5" }] });
  const expected = [
    { result: "loaded", note: expect.stringMatching(/^Paid at once, method unknown/) },
    { result: "loaded", note: expect.stringContaining("Product 1 is missing") },
  ];
  // The same without the damaged database.
  const signed = await lost().select({ name: sunatFile.fileName, xml: sunatFile.xml }).from(sunatFile);
  const files = signed.filter(({ name }) => !name.includes("-09-"));
  await raiseSeries(restored, await numbersIn(lost()), { skip: 0, apply: true });
  expect(await loadTyped(restored, files, { apply: false, kept: [] })).toMatchObject(expected);
  const undo = new Error("undo");
  const counted = restored.transaction(async (tx) => {
    await loadTyped(tx as unknown as Database, files, { apply: true, kept: [] });
    const [row] = await tx.select().from(stockBalance).where(eq(stockBalance.productId, drill));
    expect(row?.quantity).toBe("-8.0000");
    throw undo;
  });
  await expect(counted).rejects.toBe(undo);
  expect(await load()).toMatchObject(expected);
  const ofGuide = await restored.select().from(salesDocumentLine).where(isNotNull(salesDocumentLine.guideLineId));
  expect(ofGuide).toMatchObject([{ productId: drill, quantity: "4.0000" }]);
  // 3 of the boleta in the copy, 4 of the guide and 1 of the factura.
  const [balance] = await restored.select().from(stockBalance).where(eq(stockBalance.productId, drill));
  expect(balance?.quantity).toBe("-8.0000");
});

it("does not hide what it cannot bring back", async () => {
  const { tenantId, restored, lost, add, customer, issue, load, send, as, first, sunat } = await setUp(({ as }) =>
    as((w) => saveRate(w, day(-1), { buy: "3.7", sell: "3.75" })),
  );
  await as((w) => saveRate(w, day(0), { buy: "3.7", sell: "3.79" }));
  const customerId = await customer("20999999027", "Cliente S.A.");
  await issue({
    ...{ type: "factura" as const, customerId, currency: "USD" as const },
    lines: [{ description: "Bomba", quantity: "1", unitPrice: "1000" }],
  });
  const saw = await add("Sierra", { sku: "SIE-9" });
  const sold = await issue({ type: "boleta", lines: [{ productId: saw, quantity: "2", unitPrice: "50" }] });
  const back = { reasonCode: "07" as const, reason: "Devolvió uno", returnsGoods: true };
  const note = await as((w) => issueCreditNote(w, sold.id, { ...back, lines: [{ position: 1, quantity: "1" }] }));
  await send(lost(), note.document.id);
  // Never signed, and refused.
  const waiting = await as((w) => issueCreditNote(w, first.id, { ...back, reasonCode: "06" }));
  sunat.next("rejected");
  const refused = await issue({ type: "boleta", lines: [{ description: "Clavos", quantity: "1", unitPrice: "9" }] });

  const results = (rows: Awaited<ReturnType<typeof load>>) =>
    Object.fromEntries(rows.map(({ name, result, note }) => [name.slice(12), `${result}: ${note}`]));
  const nameOf = ({ series, number }: { series: string; number: number }) => `${series}-${number}`;
  expect(results(await load())).toEqual({
    [`07-${nameOf(waiting.document)}`]: "NOT LOADED: SUNAT never got it: issue it again, with a new number",
    [`03-${nameOf(refused)}`]: "NOT LOADED: SUNAT rejected it: issue another one",
    "01-F001-1": `NOT LOADED: Register the exchange rate of ${day(0)} first: it was issued with 3.790 (selling)`,
    [`03-${nameOf(sold)}`]: expect.stringContaining("Product SIE-9 is missing"),
    [`07-${nameOf(note.document)}`]: expect.stringContaining("is not accepted here yet"),
  });
  // What each one asked for.
  await writeAs(restored, tenantId, (w) => saveRate(w, day(0), { buy: "3.7", sell: "3.79" }));
  for (const { id, status } of await find(restored, "B001")) if (status === "unknown") await send(restored, id);
  const again = results(await load());
  expect(again["01-F001-1"]).toContain("loaded");
  expect(again[`07-${nameOf(note.document)}`]).toBe("loaded: Its goods come back");
  expect((await find(restored, "F001"))[0]?.exchangeRate).toBe((await find(lost(), "F001"))[0]?.exchangeRate);
});

it("refuses a file that somebody changed, and trusts the damaged database over the folder", async () => {
  const { lost, customer, issue, load, as, send, first } = await setUp();
  const customerId = await customer("20999999027", "Cliente S.A.");
  const lines = [{ description: "Bomba", quantity: "1", unitPrice: "1000" }];
  await issue({ type: "factura", customerId, lines, payment: { condition: "credit", days: 30 } });
  const [file] = await lost().select().from(sunatFile).where(eq(sunatFile.fileName, "20999999991-01-F001-1"));
  const xml = file?.xml ?? "";
  expect(readDocument(xml).instalments).toHaveLength(1);
  // As some portals and editors leave it.
  expect(readDocument(`${xml.replace("?>", "?>\r\n")}\n`).hash).toBe(file?.hash);
  expect(() => readDocument(xml.replace("Cuota001", "Contado"))).toThrow("It is not as it was signed");

  const kept = { reasonCode: "07" as const, reason: "No volvió", returnsGoods: false };
  const note = await as((w) => issueCreditNote(w, first.id, { ...kept, lines: [{ position: 1, quantity: "1" }] }));
  await send(lost(), note.document.id);
  const [credit] = await lost().select().from(sunatFile).where(eq(sunatFile.documentId, note.document.id));
  await expect(load([], ["fc01-3"])).rejects.toThrow("--kept fc01-3: there is no credit note with that name");
  const folder = [{ name: "nota.xml", xml: credit?.xml ?? "" }];
  expect(await load(folder)).toMatchObject([{ result: "loaded" }, { note: "Its goods do not come back" }]);
});

it("uses what the damaged database knows of each line, its payment and its files", async () => {
  const { restored, lost, tenantId, add, customer, issue, load, send, as, drill } = await setUp(({ as, drill }) =>
    as((w) => updateProduct(w, ["owner"], drill, { sku: "7751234567890" })),
  );
  const customerId = await customer("20999999027", "Cliente S.A.");
  const sold = await issue({
    ...{ type: "boleta" as const, customerId, payment: { condition: "credit" as const, days: 30 } },
    lines: [
      { productId: drill, quantity: "2", unitPrice: "50" },
      { productId: drill, quantity: "3", unitPrice: "33.333" },
    ],
  });
  const lines = [{ position: 2, quantity: "1" }];
  const back = { reasonCode: "07" as const, reason: "Devolvió uno", returnsGoods: true, lines };
  const note = await as((w) => issueCreditNote(w, sold.id, back));
  await send(lost(), note.document.id);
  const saw = await add("Sierra", { sku: "SIE-1" });
  await issue({ type: "boleta", lines: [{ productId: saw, quantity: "1", unitPrice: "5" }] });
  // Signed again with another certificate: SUNAT has the first one.
  const [first] = await lost().select().from(sunatFile).where(eq(sunatFile.documentId, sold.id));
  if (!first) throw new Error("No file");
  const { id: _id, createdAt: _createdAt, ...copy } = first;
  await lost()
    .insert(sunatFile)
    .values({ ...copy, hash: "another", xml: "<another/>" });

  expect((await load()).map((row) => `${row.result}: ${row.note}`)).toEqual([
    "loaded: ",
    expect.stringMatching(/^loaded: Product SIE-1 is missing: free text, no stock/),
    expect.stringMatching(/^NOT LOADED: .* is not accepted here yet/),
  ]);
  const [debt] = (await find(restored, "B001")).filter(({ number }) => number === sold.number);
  const debts = await restored
    .select()
    .from(receivable)
    .where(eq(receivable.documentId, debt?.id ?? ""));
  expect(debts).toMatchObject([{ amount: "200.00", paid: "0.00", dueDate: day(30) }]);
  await send(restored, debt?.id ?? "");
  // Of the second line, whose price it does not say.
  expect(await load()).toMatchObject([{ result: "loaded", note: "Its goods come back" }]);
  // Its product, created again, has another id.
  const boleta = await issue({ type: "boleta", lines: [{ productId: saw, quantity: "2", unitPrice: "5" }] });
  await as((w) => requestVoid(w, boleta.id, { reason: "Error", notDelivered: true, goodsLeft: false }));
  const newSaw = await writeAs(restored, tenantId, async (w) => {
    const [unit] = await units.list(restored, tenantId);
    return createProduct(w, ["owner"], { name: "Sierra", sku: "SIE-1", unitId: unit?.id ?? "" });
  });
  const asked = "Its void had been asked for: void it again";
  expect(await load()).toMatchObject([{ result: "CHECK", note: expect.stringContaining(asked) }]);
  const [ofSaw] = await restored.select().from(stockBalance).where(eq(stockBalance.productId, newSaw.id));
  expect(ofSaw?.quantity).toBe("-2.0000");
  const totals = async (db: Database) => (await find(db, "BC01")).map(({ total }) => total);
  expect(await totals(restored)).toEqual(await totals(lost()));
  const sent = await getSentFile(restored, tenantId, systemBranches(), debt?.id ?? "");
  expect(new TextDecoder().decode(sent.data)).toBe(first.xml);
});

it("leaves out a file of the folder that the damaged database has as rejected", async () => {
  const { restored, lost, issue, sunat } = await setUp();
  sunat.next("rejected");
  await issue({ type: "boleta", lines: [{ description: "Clavos", quantity: "1", unitPrice: "9" }] });
  const rows = await lost().select({ name: sunatFile.fileName, xml: sunatFile.xml }).from(sunatFile);
  const { files, over } = await filesIn(lost(), restored);
  expect(files).toEqual([]);
  const folder = rows.filter(({ name }) => over.includes(name));
  expect(await loadTyped(restored, folder, { apply: true, kept: [], over })).toMatchObject([{ result: "CHECK" }]);
  expect(await documentsOf(restored)).toHaveLength(1);
});

it("from a file, credits the line that has enough left and does not trust an internal code alone", async () => {
  const { restored, lost, tenantId, add, issue, send, as, drill } = await setUp();
  const twice = [
    { productId: drill, quantity: "2", unitPrice: "50" },
    { productId: drill, quantity: "3", unitPrice: "50" },
  ];
  const sold = await issue({ type: "boleta", lines: twice });
  const back = { reasonCode: "07" as const, reason: "Devolvió", returnsGoods: true };
  const note = await as((w) => issueCreditNote(w, sold.id, { ...back, lines: [{ position: 2, quantity: "3" }] }));
  await send(lost(), note.document.id);
  const saw = await add("Sierra");
  await issue({ type: "boleta", lines: [{ productId: saw, quantity: "1", unitPrice: "5" }] });
  // The internal code is given again, to another product.
  await writeAs(restored, tenantId, async (w) => {
    const [unit] = await units.list(restored, tenantId);
    return createProduct(w, ["owner"], { name: "Martillo", unitId: unit?.id ?? "" });
  });
  const files = await lost().select({ name: sunatFile.fileName, xml: sunatFile.xml }).from(sunatFile);
  await raiseSeries(restored, await numbersIn(lost()), { skip: 0, apply: true });
  const run = () => loadTyped(restored, files, { apply: true, kept: [] });
  const [, sawed] = await run();
  expect(sawed?.note).toMatch(/^Product \d{6} is missing: free text, no stock/);
  for (const { id, status } of await find(restored, "B001")) if (status === "unknown") await send(restored, id);
  expect(await run()).toMatchObject([{ result: "loaded", note: "Its goods come back" }]);
});

it("a register sale keeps the number that SUNAT may have, whatever TicketYa knew", async () => {
  const database = await createTestDatabase();
  closing.push(database.drop);
  const before = open(database.url);
  const { tenantId, sale, drill } = await setUpSales(before);
  await endPool(before);
  const [restored, lost] = [open(await copyOf(database.url)), open(database.url)];
  const send = sender(tenantId);
  const newSale = () =>
    sale([{ productId: drill, quantity: 1, unitPrice: 5900 }], { requestedDocument: "boleta" as const });
  const [known, inConflict] = [newSale(), newSale()];
  for (const message of [known, inConflict]) {
    await receiveSaleMessage(lost, message);
    for (const job of await issueRequestedDocuments(lost, { tenantId })) {
      if ("documentId" in job) await send(lost, job.documentId);
    }
  }
  await lost.update(salesDocument).set({ status: "conflict" }).where(eq(salesDocument.number, 2));
  await raiseSeries(restored, await numbersIn(lost), { skip: 0, apply: true });
  // TicketYa knew that SUNAT had not taken it, and then it did.
  const old = { type: "boleta" as const, series: "B001", number: 1, issuedAt: new Date(), total: "59.00" };
  await restored
    .insert(schema.recoveredDocument)
    .values({ ...old, tenantId, saleNoteId: known.data.saleNoteId, problem: "No quedó válido." });
  const { files } = await filesIn(lost, restored);
  expect(await loadTyped(restored, files, { apply: true, kept: [] })).toMatchObject([
    { result: "loaded" },
    { result: "CHECK" },
  ]);
  for (const message of [known, inConflict]) await receiveSaleMessage(restored, message);
  await issueRequestedDocuments(restored, { tenantId });
  const states = (await documentsOf(restored)).map(({ number, status }) => `${number} ${status}`);
  expect(states).toEqual(["1 unknown", "2 conflict"]);
});
