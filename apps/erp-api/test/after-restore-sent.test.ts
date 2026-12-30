import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createDb, type Database, schema } from "@ticketya/erp-db";
import { createTestDatabase } from "@ticketya/erp-db/testing";
import { toLimaDateString } from "@ticketya/shared";
import { eq } from "drizzle-orm";
import { Client, Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { FakeProvider } from "../src/einvoicing/fake";
import { FakeGuideProvider } from "../src/einvoicing/fake-guide";
import { systemBranches } from "../src/lib/branch-access";
import type { SendJob } from "../src/lib/send-queue";
import { createBranch } from "../src/services/branches";
import { issueDespatchGuide } from "../src/services/despatch-guides";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { createParty } from "../src/services/parties";
import { issueSalesDocument } from "../src/services/sales-documents";
import { requestVoid } from "../src/services/sales-voids";
import { dispatchJob, getSentFile, getSentGuide, getSignature } from "../src/services/sunat-sending";
import { createTenant, env, writeAs } from "./helpers";

const { despatchGuide, salesDocument, salesVoid, sunatAttempt } = schema;

const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});
/** Its database is dropped while the last connections close, which is not a failure. */
function poolOf(url: string): Pool {
  const pool = new Pool({ connectionString: url });
  pool.on("error", () => {});
  pool.on("connect", (client) => client.on("error", () => {}));
  return pool;
}
function open(url: string): Database {
  const pool = poolOf(url);
  closing.push(() => pool.end());
  return createDb(pool);
}

/** The same rows in another database, as a backup loaded later. */
async function copyOf(url: string): Promise<string> {
  const server = new URL(url);
  const source = server.pathname.slice(1);
  server.pathname = "/postgres";
  const copy = new URL(url);
  copy.pathname = `/erp_test_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const run = async (text: string) => {
    const client = new Client({ connectionString: server.href });
    await client.connect();
    await client.query(text).finally(() => client.end());
  };
  await run(`create database ${copy.pathname.slice(1)} template ${source}`);
  closing.push(() => run(`drop database ${copy.pathname.slice(1)} with (force)`));
  return copy.href;
}

const command = (url: string, ...args: string[]) =>
  new Promise<{ code: number; output: string }>((resolve) => {
    const cwd = fileURLToPath(new URL("..", import.meta.url));
    const options = { cwd, env: { ...process.env, ERP_RESTORE_DATABASE_URL: url } };
    execFile("node_modules/.bin/tsx", ["scripts/after-restore/index.ts", ...args], options, (error, stdout, stderr) =>
      resolve({ code: Number(error?.code ?? 0), output: stdout + stderr }),
    );
  });

/** A factura, two boletas and a guide that wait, and the void of a boleta that SUNAT already accepted. */
async function business() {
  const database = await createTestDatabase();
  closing.push(database.drop);
  const pool = poolOf(database.url);
  const db = createDb(pool);
  const [sunat, guides] = [new FakeProvider(), new FakeGuideProvider()];
  const clock = { now: Date.now() + 60_000 };
  /** Sends it as the queue does, from whichever database. */
  const send = async (on: Database, job: SendJob) => {
    for (let n = 0; n < 6; n++) {
      const options = { provider: sunat, guideProvider: guides, now: () => new Date(clock.now) };
      const at = await dispatchJob(on, env, job, options);
      if (!at) break;
      clock.now = Math.max(clock.now, at.getTime());
    }
  };
  const { tenantId } = await createTenant(db);
  const as = <T>(run: Parameters<typeof writeAs<T>>[2]) => writeAs(db, tenantId, run);
  await as(addInitialIgvRate);
  const place = { address: "Av. Principal 100", ubigeo: "150101" };
  const { id: branchId } = await as((w) => createBranch(w, { name: "Centro", establishmentCode: "0000", ...place }));
  const { id: customerId } = await as((w) =>
    createParty(w, ["owner"], { docType: "ruc", docNumber: "20999999027", name: "Cliente S.A.", isCustomer: true }),
  );
  const issue = async (type: "factura" | "boleta") => {
    const { document } = await as((w) =>
      issueSalesDocument(w, {
        branchId,
        type,
        customerId: type === "factura" ? customerId : null,
        currency: "PEN",
        lines: [{ description: "Corte", quantity: "1", unitPrice: "118" }],
        payment: { condition: "cash", payments: [{ method: "cash" }] },
      }),
    );
    return document.id;
  };
  const voided = await issue("boleta");
  await send(db, { tenantId, documentId: voided });
  await as((w) => requestVoid(w, voided, { reason: "Se anuló la venta", notDelivered: true, goodsLeft: false }));
  const [voidRow] = await db.select().from(salesVoid).where(eq(salesVoid.documentId, voided));
  const [factura, boleta, unsent] = [await issue("factura"), await issue("boleta"), await issue("boleta")];
  const { guide } = await as((w) =>
    issueDespatchGuide(w, ["owner"], {
      branchId,
      recipientId: customerId,
      reason: { kind: "sale", movesStock: false },
      transportDate: toLimaDateString(new Date()),
      transport: { kind: "private_light" },
      grossWeight: { value: "10", unit: "KGM" },
      packages: 1,
      destination: { address: "Jr. Obra 5", ubigeo: "150102" },
      lines: [{ description: "Clavos", quantity: "2" }],
    }),
  );
  await pool.end();
  const jobs = {
    factura: { tenantId, documentId: factura },
    boleta: { tenantId, documentId: boleta },
    voided: { tenantId, voidId: voidRow?.id ?? "" },
    guide: { tenantId, guideId: guide.id },
    unsent: { tenantId, documentId: unsent },
  } satisfies Record<string, SendJob>;
  const statusOf = async (on: Database) => {
    const documents = await on.select().from(salesDocument);
    const status = (id: string) => documents.find((row) => row.id === id)?.status;
    const [guideRow] = await on.select().from(despatchGuide);
    const [ofVoid] = await on.select().from(salesVoid);
    return {
      factura: status(factura),
      boleta: status(boleta),
      unsent: status(unsent),
      voidedDocument: status(voided),
      void: ofVoid?.status,
      guide: guideRow?.status,
    };
  };
  return { url: database.url, jobs, send, statusOf, sunat, clock };
}

describe("after-restore sent", () => {
  it("what reached SUNAT after the copy is ours, and what did not is sent", async () => {
    const { url, jobs, send, statusOf, clock } = await business();
    const [copy, unmarked] = [await copyOf(url), await copyOf(url)];
    // Life went on in the database that will be lost.
    const lost = open(url);
    for (const job of [jobs.factura, jobs.boleta, jobs.voided, jobs.guide]) await send(lost, job);
    expect(await statusOf(lost)).toMatchObject({
      factura: "accepted",
      boleta: "accepted",
      void: "done",
      guide: "accepted",
    });
    clock.now += 60 * 60_000;

    const dry = await command(copy, "sent");
    expect(dry).toMatchObject({ code: 0, output: expect.stringContaining("Nothing was changed") });
    expect(dry.output).toContain("3 documents, 1 voids, 1 guides");
    expect(await command(copy, "sent", "--apply")).toMatchObject({ code: 0 });
    expect((await command(copy, "sent", "--apply")).output).toContain("0 documents, 0 voids, 0 guides");

    const restored = open(copy);
    for (const job of Object.values(jobs)) await send(restored, job);
    expect(await statusOf(restored)).toEqual({
      factura: "accepted",
      boleta: "accepted",
      unsent: "accepted",
      voidedDocument: "voided",
      void: "done",
      guide: "accepted",
    });

    // Each one can be printed and downloaded with the file that was signed again.
    for (const { tenantId, documentId } of [jobs.factura, jobs.boleta, jobs.unsent]) {
      expect(await getSignature(restored, tenantId, systemBranches(), documentId)).toBeTruthy();
      expect((await getSentFile(restored, tenantId, systemBranches(), documentId)).fileName).toContain("20999999991");
    }
    expect((await getSentGuide(restored, jobs.guide.tenantId, systemBranches(), jobs.guide.guideId)).data).toBeTruthy();

    // What happens without the command: SUNAT has our boleta, and the ERP takes it for somebody else's.
    const forgetful = open(unmarked);
    await send(forgetful, jobs.boleta);
    expect(await statusOf(forgetful)).toMatchObject({ boleta: "conflict" });
  });

  it("one that was voided after the copy waits for a person, who gives back its debt and its goods", async () => {
    const { url, jobs, send, statusOf, sunat, clock } = await business();
    await command(url, "sent", "--apply");
    const db = open(url);
    // Nobody can take it for something that SUNAT does not have.
    expect(await statusOf(db)).toMatchObject({
      factura: "unknown",
      boleta: "unknown",
      void: "unknown",
      guide: "unknown",
    });
    clock.now += 60 * 60_000;
    sunat.nextStatus({ kind: "voided" });
    await send(db, jobs.factura);
    expect(await statusOf(db)).toMatchObject({ factura: "conflict" });
  });

  it("marks one that was being looked up, and only once", async () => {
    const { url, jobs } = await business();
    const db = open(url);
    const { tenantId, documentId } = jobs.factura;
    await db.insert(sunatAttempt).values({ tenantId, documentId, kind: "lookup" });
    expect((await command(url, "sent", "--apply")).output).toContain("3 documents");
    expect((await command(url, "sent", "--apply")).output).toContain("0 documents");
  });

  it("leaves alone what is not waiting", async () => {
    const { url, jobs, send } = await business();
    const db = open(url);
    for (const job of Object.values(jobs)) await send(db, job);
    const before = await db.$count(sunatAttempt);
    expect((await command(url, "sent", "--apply")).output).toContain("0 documents, 0 voids, 0 guides");
    expect(await db.$count(sunatAttempt)).toBe(before);
  });
});
