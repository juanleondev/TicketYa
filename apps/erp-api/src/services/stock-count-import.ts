import { schema } from "@ticketya/erp-db";
import { toQuantity } from "@ticketya/erp-db/decimal";
import { and, eq, inArray, isNotNull, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { Write } from "../lib/write";
import { isServiceUnit } from "../schemas/product-catalogs";
import type { ImportCountRequest, ImportCountResponse } from "../schemas/stock-counts";
import { paddedCode } from "./products";
import { lockOpenCount, saveCountLines } from "./stock-counts";

const { product, stockBalance, stockCountLine, unit } = schema;
type Problems = ImportCountResponse["problems"];

/** Undoes the request, which leaves nothing, not even its key: the same one may go again. None: nothing changed. */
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

/** As people see it, or without its zeros, which Excel drops. Not a longer one: that is some other label. */
function internalCode(code: string): number | null {
  const number = /^\d{1,9}$/.test(code) ? Number(code) : 0;
  return number > 0 && (code === String(number) || code === paddedCode(number)) ? number : null;
}

type Kind = Exclude<ImportCountRequest["codeType"], "any">;
interface Candidate {
  id: string;
  /** Whether the count expects it: it is in use, or something of it is left there. */
  expected: boolean;
  isService: boolean;
}

/** The products each code may be. Those the count expects win over the ones that are no longer used. */
async function findByCode({ tx, tenantId }: Write, warehouseId: string, { rows, codeType }: ImportCountRequest) {
  const found: Record<Kind, Map<string, Candidate[]>> = {
    internal: new Map(),
    commercial: new Map(),
    barcode: new Map(),
    previous: new Map(),
  };
  const kinds = codeType === "any" ? (Object.keys(found) as Kind[]) : [codeType];
  // In Postgres, like the indexes.
  const lower = (column: PgColumn) => sql<string | null>`lower(${column})`;
  const { sku, barcode, previousCode } = product;
  for (const part of chunks([...new Set(rows.map(({ code }) => code.toLowerCase()))])) {
    const numbers = part.flatMap((code) => internalCode(code) ?? []);
    const conditions: Record<Kind, SQL | undefined> = {
      internal: numbers.length > 0 ? inArray(product.code, numbers) : undefined,
      commercial: inArray(lower(sku), part),
      barcode: inArray(lower(barcode), part),
      previous: inArray(lower(previousCode), part),
    };
    const products = await tx
      .select({
        id: product.id,
        internal: sql<string>`${product.code}::text`,
        commercial: lower(sku),
        barcode: lower(barcode),
        previous: lower(previousCode),
        inUse: sql<boolean>`${product.active} and ${product.deletedAt} is null`,
        deletedAt: product.deletedAt,
        left: sql<boolean>`coalesce(${stockBalance.quantity}, 0) <> 0`,
        unit: unit.sunatCode,
      })
      .from(product)
      .innerJoin(unit, and(eq(unit.tenantId, tenantId), eq(unit.id, product.unitId)))
      .leftJoin(
        stockBalance,
        and(
          eq(stockBalance.tenantId, tenantId),
          eq(stockBalance.warehouseId, warehouseId),
          eq(stockBalance.productId, product.id),
        ),
      )
      // Without numbers there may be nothing to look for.
      .where(and(eq(product.tenantId, tenantId), or(sql`false`, ...kinds.map((kind) => conditions[kind]))));
    for (const row of products) {
      if (row.deletedAt && !row.left) continue;
      const candidate = {
        id: row.id,
        expected: row.inUse || row.left,
        isService: isServiceUnit(row.unit) && !row.left,
      };
      for (const kind of kinds) {
        const key = row[kind];
        if (key !== null) found[kind].set(key, [...(found[kind].get(key) ?? []), candidate]);
      }
    }
  }
  return (code: string): Candidate[] => {
    const all = new Map<string, Candidate>();
    for (const kind of kinds) {
      const key = kind === "internal" ? String(internalCode(code)) : code.toLowerCase();
      for (const candidate of found[kind].get(key) ?? []) all.set(candidate.id, candidate);
    }
    const expected = [...all.values()].filter((candidate) => candidate.expected);
    return expected.length > 0 ? expected : [...all.values()];
  };
}

/** What the open counts of the warehouse already have, with the count that has it. */
async function alreadyCounted(
  { tx, tenantId }: Write,
  warehouseId: string,
): Promise<Map<string, { countId: string; quantity: string | null }>> {
  const rows = await tx
    .select({
      productId: stockCountLine.productId,
      countId: stockCountLine.countId,
      quantity: stockCountLine.countedQuantity,
    })
    .from(stockCountLine)
    .where(
      and(
        eq(stockCountLine.tenantId, tenantId),
        eq(stockCountLine.warehouseId, warehouseId),
        eq(stockCountLine.open, true),
        isNotNull(stockCountLine.countedQuantity),
      ),
    );
  return new Map(rows.map((row) => [row.productId, row]));
}

/** Saves all the rows, or throws `RowProblems` with the ones to fix. */
export async function importCount(w: Write, id: string, input: ImportCountRequest): Promise<ImportCountResponse> {
  const { warehouseId } = await lockOpenCount(w, id);
  // The same for every part, or a sale made meanwhile would look like a difference.
  const countedAt = input.countedAt ?? new Date().toISOString();
  const productsOf = await findByCode(w, warehouseId, input);
  const counted = await alreadyCounted(w, warehouseId);
  const quantities = new Map<string, string>();
  const rowOf = new Map<string, number>();
  const problemOf = ([found, another]: Candidate[]): Problems[number]["problem"] | null => {
    if (!found) return "unknown";
    if (another) return "ambiguous";
    if (quantities.has(found.id)) return "repeated";
    if (found.isService) return "service";
    const before = counted.get(found.id);
    return before && before.countId !== id ? "in_another_count" : null;
  };
  const problems: Problems = [];
  for (const [row, { code, quantity, replaces }] of input.rows.entries()) {
    const found = productsOf(code);
    const problem = problemOf(found);
    if (problem || !found[0]) {
      problems.push({ row, code, problem: problem ?? "unknown" });
      continue;
    }
    rowOf.set(found[0].id, row);
    quantities.set(found[0].id, toQuantity(quantity));
    const before = counted.get(found[0].id)?.quantity;
    if (before && before !== toQuantity(quantity) && before !== (replaces && toQuantity(replaces))) {
      problems.push({ row, code, problem: "already_counted", counted: before });
    }
  }
  if (problems.length > 0) throw new RowProblems(problems);
  // The list of the count, exported, has what was already counted too. Saved again with a later time, what was sold
  // in between would become a difference.
  const lines = [...quantities]
    .filter(([productId, quantity]) => counted.get(productId)?.quantity !== quantity)
    .map(([productId, quantity]) => ({ productId, quantity, countedAt }));
  // There is nothing to write.
  if (lines.length === 0) throw new RowProblems([]);
  // The products are locked in the same order as everyone else, also between parts.
  lines.sort((a, b) => (a.productId < b.productId ? -1 : 1));
  const again = new Set<string>();
  for (const part of chunks(lines)) {
    await saveCountLines(w, id, { lines: part }, (productId) => again.add(productId));
  }
  for (const productId of again) {
    const row = rowOf.get(productId) ?? 0;
    problems.push({ row, code: input.rows[row]?.code ?? "", problem: "count_again" });
  }
  if (problems.length > 0) throw new RowProblems(problems.sort((a, b) => a.row - b.row));
  return { saved: lines.length, problems: [] };
}
