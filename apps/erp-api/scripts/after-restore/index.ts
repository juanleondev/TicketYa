import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createDb, type Database } from "@ticketya/erp-db";
import { Client, Pool } from "pg";
import { describeError } from "../../src/lib/errors";
import { numbersIn, numbersOf, raiseSeries, type UsedNumber } from "./numbers";
import { parseKnownSales } from "./ticketya";

/**
 * What to do after loading a backup and before the ERP opens again, following docs/erp/backups.md. Without
 * `--apply` it only says what it would do.
 */
const USAGE = `Usage: pnpm --filter @ticketya/erp-api after-restore numbers --sales <file> [options]
  --sales <file>            what TicketYa knows, from the query in docs/erp/backups.md
  --seen <tenant>/F001-250  a number on a printed document or in SUNAT's portal; can be repeated
  --skip <n>                numbers to skip in every series for the documents nobody saw (1000)
  --apply                   write the changes
Reads ERP_RESTORE_DATABASE_URL (the new database, owner role) and, if the damaged one can still be read,
ERP_DAMAGED_DATABASE_URL.`;

async function withDb<T>(name: string, run: (db: Database) => Promise<T>): Promise<T> {
  const url = process.env[name];
  if (!url || !URL.canParse(url) || new Client({ connectionString: url }).host.split(".")[0]?.endsWith("-pooler")) {
    throw new Error(`Set ${name} to a direct connection string (a valid URL, without "-pooler").`);
  }
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    return await run(createDb(pool));
  } finally {
    await pool.end();
  }
}

function parseSeen(text: string): UsedNumber {
  const [, tenantId, series, number] = /^(.+)\/([A-Z][0-9A-Z]{3})-(\d{1,8})$/.exec(text) ?? [];
  if (!tenantId || !series || !Number(number)) throw new Error(`"${text}" is not like <tenant>/F001-250.`);
  return { tenantId, series, number: Number(number) };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      sales: { type: "string" },
      seen: { type: "string", multiple: true, default: [] },
      skip: { type: "string", default: "1000" },
      apply: { type: "boolean", default: false },
    },
  });
  const skip = Number(values.skip);
  if (positionals.join() !== "numbers" || !values.sales || !/^\d{1,6}$/.test(values.skip)) throw new Error(USAGE);

  const { ERP_DAMAGED_DATABASE_URL: damaged, ERP_RESTORE_DATABASE_URL: restored } = process.env;
  if (damaged && damaged === restored) throw new Error("The damaged database and the new one are the same.");
  const used = [
    ...numbersOf(parseKnownSales(readFileSync(values.sales, "utf8"))),
    ...values.seen.map(parseSeen),
    ...(damaged ? await withDb("ERP_DAMAGED_DATABASE_URL", numbersIn) : []),
  ];
  const { raised, missing } = await withDb("ERP_RESTORE_DATABASE_URL", (db) =>
    raiseSeries(db, used, { skip, apply: values.apply }),
  );
  console.table(raised.map(({ lastSeen, from, to, ...row }) => ({ ...row, "last seen": lastSeen, from, to })));
  console.log(values.apply ? `Raised ${raised.length} series.` : "Nothing was changed. Add --apply to do it.");
  if (missing.length === 0) return;
  console.error("These series were created after the copy. Create them again, before issuing, from this number on:");
  for (const { tenantId, series, number } of missing) {
    console.error(`- ${series} of ${tenantId}: ${number + 1 + skip}`);
  }
  process.exitCode = 2;
}

main().catch((error) => {
  // Never the whole error: it may carry the connection string.
  console.error(error?.cause ? describeError(error) : error?.message || describeError(error));
  process.exitCode = 1;
});
