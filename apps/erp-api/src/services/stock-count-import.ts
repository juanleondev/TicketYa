import { schema } from "@ticketya/erp-db";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Write } from "../lib/write";
import type { ImportCountRequest, ImportCountResponse } from "../schemas/stock-counts";
import { lockOpenCount, saveCountLines } from "./stock-counts";

const { product } = schema;
type Problems = ImportCountResponse["problems"];

/** Undoes the request, which leaves nothing, not even its key: the same one may go again with the rows fixed. */
export class RowProblems extends Error {
  constructor(readonly problems: Problems) {
    super("Some rows cannot be imported");
  }
}

/** Codes per query, and lines per audit row. */
const CHUNK = 500;
function* chunks<T>(rows: readonly T[]): Generator<T[]> {
  for (let i = 0; i < rows.length; i += CHUNK) yield rows.slice(i, i + CHUNK);
}

/** Only digits, and small enough for the column. */
const internalCode = (code: string) => (/^0*\d{1,9}$/.test(code) ? Number(code) : null);

/** The products each code may be. One in use wins over those that were deactivated with the same code. */
async function findByCode({ tx, tenantId }: Write, codes: string[]): Promise<(code: string) => string[]> {
  const found = new Map<string, { id: string; active: boolean }[]>();
  const add = (key: string | null, row: { id: string; active: boolean }) => {
    if (key === null) return;
    const rows = found.get(key) ?? [];
    if (!rows.some(({ id }) => id === row.id)) found.set(key, [...rows, row]);
  };
  for (const part of chunks([...new Set(codes.map((code) => code.toLowerCase()))])) {
    const numbers = part.flatMap((code) => internalCode(code) ?? []);
    const rows = await tx
      .select({
        id: product.id,
        active: product.active,
        code: product.code,
        // In Postgres, like its indexes.
        sku: sql<string | null>`lower(${product.sku})`,
        barcode: sql<string | null>`lower(${product.barcode})`,
        previousCode: sql<string | null>`lower(${product.previousCode})`,
      })
      .from(product)
      .where(
        and(
          eq(product.tenantId, tenantId),
          isNull(product.deletedAt),
          or(
            inArray(sql`lower(${product.sku})`, part),
            inArray(sql`lower(${product.barcode})`, part),
            inArray(sql`lower(${product.previousCode})`, part),
            numbers.length > 0 ? inArray(product.code, numbers) : undefined,
          ),
        ),
      );
    for (const row of rows) {
      add(`#${row.code}`, row);
      for (const code of [row.sku, row.barcode, row.previousCode]) add(code, row);
    }
  }
  return (code) => {
    const number = internalCode(code);
    const rows = [
      ...(found.get(code.toLowerCase()) ?? []),
      ...(number === null ? [] : (found.get(`#${number}`) ?? [])),
    ];
    const inUse = rows.filter((row) => row.active);
    return [...new Set((inUse.length > 0 ? inUse : rows).map((row) => row.id))];
  };
}

/** Saves all the rows, or throws `RowProblems` with the ones to fix. */
export async function importCount(w: Write, id: string, input: ImportCountRequest): Promise<ImportCountResponse> {
  await lockOpenCount(w, id);
  const productsOf = await findByCode(
    w,
    input.rows.map((row) => row.code),
  );
  const problems: Problems = [];
  const quantities = new Map<string, string>();
  for (const [row, { code, quantity }] of input.rows.entries()) {
    const [productId, another] = productsOf(code);
    if (!productId) problems.push({ row, code, problem: "unknown" });
    else if (another) problems.push({ row, code, problem: "ambiguous" });
    else if (quantities.has(productId)) problems.push({ row, code, problem: "repeated" });
    else quantities.set(productId, quantity);
  }
  if (problems.length > 0) throw new RowProblems(problems);
  const { countedAt } = input;
  const lines = [...quantities].map(([productId, quantity]) => ({ productId, quantity, countedAt }));
  // The products are locked in the same order as everyone else, also between parts.
  lines.sort((a, b) => (a.productId < b.productId ? -1 : 1));
  for (const part of chunks(lines)) await saveCountLines(w, id, { lines: part });
  return { saved: lines.length, problems: [] };
}
