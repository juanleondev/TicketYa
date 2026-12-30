import { schema } from "@ticketya/erp-db";
import { asc, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import type { Issue, Receipt } from "../src/einvoicing/provider";
import { systemBranches } from "../src/lib/branch-access";
import { createBranch } from "../src/services/branches";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { issueSalesDocument } from "../src/services/sales-documents";
import { SALES_DOCUMENT, type Sendable } from "../src/services/sendable";
import { dispatch, getDocumentSending } from "../src/services/sunat-sending";
import { createTenant, env, useDb, writeAs } from "./helpers";

const db = useDb();
const MINUTE = 60_000;

type Answer =
  | { kind: "received"; ticket: string }
  | { kind: "processing" }
  | { kind: "accepted"; receipt: Receipt }
  | { kind: "account_blocked"; issues: Issue[] };

/** Something that SUNAT answers with a ticket, as voids and guides, on the rows of a document. */
function ticketed(answers: Answer[]) {
  const asked: (string | undefined)[] = [];
  const kind: Sendable<object, { issuerRuc: string; documentId: string }, Answer> = {
    ...SALES_DOCUMENT,
    connect: () => ({}),
    load: async (_tx, _tenantId, id) => ({ issuerRuc: "20999999991", documentId: id }),
    firstStep: ({ progress }) => ({ do: progress.past.some(({ ticket }) => ticket) ? "lookup" : "send" }),
    needsNewFile: () => true,
    prepare: async () => ({ fileName: "file", xml: "<a></a>", hash: "hash" }),
    send: async () => answers.shift() as Answer,
    lookUp: async ({ progress }, payload) => {
      asked.push(progress.past.findLast(({ ticket }) => ticket)?.ticket, payload?.fileName);
      return answers.shift() as Answer;
    },
    decide: (_step, { kind: outcome }) => {
      if (outcome === "accepted") return { status: "accepted", next: "stop" };
      if (outcome === "account_blocked") return { status: "processing", next: "stop", pause: true };
      return { status: "processing", next: "later" };
    },
  };
  return { kind, asked };
}

async function setUp() {
  const { tenantId } = await createTenant(db);
  const as = <T>(run: Parameters<typeof writeAs<T>>[2]) => writeAs(db, tenantId, run);
  await as(addInitialIgvRate);
  const { id: branchId } = await as((w) => createBranch(w, { name: "Centro", establishmentCode: "0000" }));
  const { document } = await as((w) =>
    issueSalesDocument(w, {
      branchId,
      type: "boleta",
      customerId: null,
      currency: "PEN",
      lines: [{ description: "Corte", quantity: "1", unitPrice: "118" }],
      payment: { condition: "cash", payments: [{ method: "cash" }] },
    }),
  );
  return { tenantId, id: document.id };
}

it("what SUNAT answers with a ticket is asked for with it until it is settled", async () => {
  const target = await setUp();
  const receipt = { fileName: "R-file.zip", zip: new Uint8Array([1]) };
  const { kind, asked } = ticketed([
    { kind: "received", ticket: "123" },
    { kind: "processing" },
    { kind: "accepted", receipt },
  ]);
  let at: Date | null = new Date(Date.now() + MINUTE);
  for (let run = 0; run < 3; run++) {
    const now = at as Date;
    at = await dispatch(db, env, kind, target, { now: () => now });
  }
  expect(at).toBeNull();
  expect(asked).toEqual(["123", "file", "123", "file"]);
  const { status, attempts } = await getDocumentSending(db, target.tenantId, systemBranches(), target.id);
  expect(status).toBe("accepted");
  expect(attempts.map((row) => `${row.kind}:${row.outcome}:${row.hasReceipt}`)).toEqual([
    "send:received:false",
    "lookup:processing:false",
    "lookup:accepted:true",
  ]);
  const files = await db
    .select()
    .from(schema.sunatFile)
    .where(eq(schema.sunatFile.tenantId, target.tenantId))
    .orderBy(asc(schema.sunatFile.id));
  expect(files).toHaveLength(1);
});

it("any kind can stop the business, and the pause names its document", async () => {
  const target = await setUp();
  const { kind } = ticketed([{ kind: "account_blocked", issues: [{ code: "0102", message: "No" }] }]);
  const later = new Date(Date.now() + MINUTE);
  expect(await dispatch(db, env, kind, target, { now: () => later })).toBeNull();
  const [pause] = await db.select().from(schema.sunatPause).where(eq(schema.sunatPause.tenantId, target.tenantId));
  expect(pause).toMatchObject({ documentId: target.id, issues: [{ code: "0102" }], resumedAt: null });
});
