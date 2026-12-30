import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createDb, type Database } from "@ticketya/erp-db";
import { Client, Pool } from "pg";
import { describeError } from "../../src/lib/errors";
import { MAX_DOCUMENT_NUMBER } from "../../src/schemas/document-series";
import { isUrgent, loadDocuments, WHAT } from "./documents";
import { numbersIn, raiseSeries } from "./numbers";
import { markSent } from "./sent";
import { parseNumbers, parseStatuses, type UsedNumber } from "./ticketya";
import { filesIn, loadTyped, readFolder } from "./typed";

/**
 * What to do after loading a backup and before the ERP opens again, following docs/erp/backups.md. Without
 * `--apply` it only says what it would do.
 */
const USAGE = `Usage: pnpm --filter @ticketya/erp-api after-restore <step> [--apply]
  numbers    moves every series past the numbers given since the copy
    --sales <file>            the answer of TicketYa to numbers.sql, see docs/erp/backups.md
    --seen <tenant>/F001-250  a number on a printed document or in SUNAT's portal; can be repeated
    --skip <n>                numbers to skip in every series for the documents nobody saw (1000)
  documents  the sales of the registers get the documents that they had, never a second one
    --sales <file>            the answer of TicketYa to documents.sql
  typed      facturas, boletas and credit notes typed in the ERP after the copy, from their XML
    --files <folder>          XML files, from SUNAT's portal or a customer. Also reads ERP_DAMAGED_DATABASE_URL
    --kept <RUC-07-FC01-3>    a credit note of the folder whose goods did not come back; can be repeated
  sent       what was waiting for SUNAT in the copy may have reached it
  --apply    write the changes
Reads ERP_RESTORE_DATABASE_URL (the new database, owner role). \`numbers\` and \`typed\` also read
ERP_DAMAGED_DATABASE_URL, if the damaged one can still be read.`;

async function withDb<T>(name: string, run: (db: Database) => Promise<T>): Promise<T> {
  const url = process.env[name];
  if (!url || !URL.canParse(url) || new Client({ connectionString: url }).host.split(".")[0]?.endsWith("-pooler")) {
    throw new Error(`Set ${name} to a direct connection string (a valid URL, without "-pooler").`);
  }
  const pool = new Pool({ connectionString: url, max: 1 });
  // Without these a connection that breaks ends the process with a trace. Its query fails anyway.
  pool.on("error", () => {});
  pool.on("connect", (client) => client.on("error", () => {}));
  try {
    return await run(createDb(pool));
  } finally {
    await pool.end();
  }
}

/** The same database can be written in many ways. */
function placeOf(url: string): string {
  const { host, port, database } = new Client({ connectionString: url });
  return `${host}:${port}/${database}`;
}

function damagedUrl(): string | undefined {
  const { ERP_DAMAGED_DATABASE_URL: damaged, ERP_RESTORE_DATABASE_URL: restored } = process.env;
  if (damaged && restored && placeOf(damaged) === placeOf(restored)) {
    throw new Error("The damaged database and the new one are the same.");
  }
  return damaged;
}

function parseSeen(text: string): UsedNumber {
  const [, tenantId, series, number] = /^(.+)\/([A-Z][0-9A-Z]{3})-(\d{1,8})$/.exec(text) ?? [];
  if (!tenantId || !series || !Number(number)) throw new Error(`"${text}" is not like <tenant>/F001-250.`);
  return { tenantId, series, number: Number(number) };
}

const NOT_APPLIED = "Nothing was changed. Add --apply to do it.";

async function numbers(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      sales: { type: "string" },
      seen: { type: "string", multiple: true, default: [] },
      skip: { type: "string", default: "1000" },
      apply: { type: "boolean", default: false },
    },
  });
  const skip = Number(values.skip);
  if (!values.sales || !/^\d{1,6}$/.test(values.skip)) throw new Error(USAGE);

  const damaged = damagedUrl();
  const used = [
    ...parseNumbers(readFileSync(values.sales, "utf8")),
    ...values.seen.map(parseSeen),
    ...(damaged ? await withDb("ERP_DAMAGED_DATABASE_URL", numbersIn) : []),
  ];
  const { raised, missing } = await withDb("ERP_RESTORE_DATABASE_URL", (db) =>
    raiseSeries(db, used, { skip, apply: values.apply }),
  );
  console.table(
    raised.map(({ tenantId, series, lastSeen, from, to, restored }) => ({
      tenant: tenantId,
      series,
      "last seen": lastSeen,
      from,
      to,
      note: restored ? "was deleted: comes back inactive" : "",
    })),
  );
  console.log(values.apply ? `Raised ${raised.length} series.` : NOT_APPLIED);
  if (missing.length === 0) return;
  console.error(
    'Created after the copy. Follow "Series created after the copy" in docs/erp/backups.md, from these numbers on:',
  );
  for (const { tenantId, series, number } of missing) {
    const next = number + 1 + skip;
    console.error(
      `- ${series} of ${tenantId}: ${next > MAX_DOCUMENT_NUMBER ? "used up, choose another series" : next}`,
    );
  }
  process.exitCode = 2;
}

async function documents(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { sales: { type: "string" }, apply: { type: "boolean", default: false } },
  });
  if (!values.sales) throw new Error(USAGE);
  const statuses = parseStatuses(readFileSync(values.sales, "utf8"));
  const known = await withDb("ERP_RESTORE_DATABASE_URL", (db) => loadDocuments(db, statuses, values));
  console.table(known.map(({ tenantId, name, total, what }) => ({ tenant: tenantId, name, total, what: WHAT[what] })));
  console.log(
    `${known.length} documents that the copy does not have as TicketYa. ${values.apply ? 'Loaded, but the "NOT LOADED" ones.' : NOT_APPLIED}`,
  );
  if (known.some(isUrgent)) process.exitCode = 2;
}

async function typed(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      files: { type: "string" },
      kept: { type: "string", multiple: true, default: [] },
      apply: { type: "boolean", default: false },
    },
  });
  const damaged = damagedUrl();
  if (!values.files && !damaged) throw new Error(USAGE);
  // Before anything else: a wrong folder must not wait for the databases.
  const folder = values.files ? readFolder(values.files) : [];
  const done = await withDb("ERP_RESTORE_DATABASE_URL", async (db) => {
    const { files, left, over } = damaged
      ? await withDb("ERP_DAMAGED_DATABASE_URL", (lost) => filesIn(lost, db))
      : { files: [], left: [], over: [] };
    return [...left, ...(await loadTyped(db, [...files, ...folder], { ...values, over }))];
  });
  console.table(done.map(({ name, total, result, note }) => ({ document: name, total, result, note })));
  const left = done.filter(({ result }) => result !== "loaded").length;
  console.log(
    `${done.length - left} of ${done.length} documents ${values.apply ? "loaded." : `would load. ${NOT_APPLIED}`}`,
  );
  if (left > 0) process.exitCode = 2;
}

async function sent(args: string[]) {
  const { values } = parseArgs({ args, options: { apply: { type: "boolean", default: false } } });
  const { documents, voids, guides } = await withDb("ERP_RESTORE_DATABASE_URL", (db) => markSent(db, values));
  console.log(`Waiting for SUNAT in the copy: ${documents} documents, ${voids} voids, ${guides} guides.`);
  console.log(values.apply ? "The ERP will take them as sent without an answer." : NOT_APPLIED);
}

async function main() {
  const [step, ...args] = process.argv.slice(2);
  if (step === "numbers") return numbers(args);
  if (step === "documents") return documents(args);
  if (step === "typed") return typed(args);
  if (step === "sent") return sent(args);
  throw new Error(USAGE);
}

main().catch((error) => {
  // Never the whole error: it may carry the connection string.
  console.error(error?.cause ? describeError(error) : error?.message || describeError(error));
  process.exitCode = 1;
});
