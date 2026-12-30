import type { XlsxCell } from "@ticketya/shared/xlsx";
import type { ReactNode } from "react";

/** Filters of a list. A missing one does not filter. */
export type ListFilters = Partial<Record<string, string>>;

/** What a list asks the API for: text filters, as they go in the query string. */
export type ListQuery = ListFilters & { page: string; pageSize: string };

export interface ListPage<Row> {
  rows: Row[];
  /** Rows matching the filters, in all pages. */
  total: number;
  /** Something about all of them, shown above the table: their totals. */
  summary?: ReactNode;
  /** Something to know also when there are no rows. */
  notice?: ReactNode;
}

export interface Column<Row> {
  header: string;
  /** Leave it out for columns that are only in Excel. */
  cell?: (row: Row) => ReactNode;
  /** The same data in Excel. Leave it out for columns that are only buttons. */
  excel?: (row: Row) => XlsxCell;
  /** Width in Excel, in characters. */
  width?: number;
  className?: string;
}

export const PAGE_SIZE = 50;
/** The most the API gives at once. */
const EXPORT_PAGE_SIZE = 100;
export const EXPORT_LIMIT = 10_000;

/** What the user can solve on their own, with the message to show. */
export class ListExportError extends Error {}

/**
 * Every row that matches the filters. Rows added meanwhile push others to the next page, so repeated
 * ones are left out; with fewer rows than at the start, it fails instead of giving an incomplete
 * file. It cannot tell when one is removed and another added further down during the export.
 */
export async function fetchAllRows<Row>(
  fetchPage: (query: ListQuery) => Promise<ListPage<Row>>,
  rowKey: (row: Row) => string,
  filters: ListFilters,
  onProgress?: (done: number, total: number) => void,
): Promise<Row[]> {
  const rows = new Map<string, Row>();
  let expected: number | undefined;
  for (let page = 1; ; page++) {
    const { rows: found, total } = await fetchPage({
      ...filters,
      page: String(page),
      pageSize: String(EXPORT_PAGE_SIZE),
    });
    expected ??= total;
    if (expected > EXPORT_LIMIT) {
      throw new ListExportError(
        `Son ${expected.toLocaleString("es-PE")} filas y se exportan hasta ${EXPORT_LIMIT.toLocaleString("es-PE")}. Usa los filtros para exportar por partes.`,
      );
    }
    for (const row of found) rows.set(rowKey(row), row);
    onProgress?.(Math.min(rows.size, expected), expected);
    if (found.length < EXPORT_PAGE_SIZE) break;
  }
  if (rows.size < expected) throw new ListExportError("La lista cambió mientras se leía. Inténtalo de nuevo.");
  return [...rows.values()];
}
