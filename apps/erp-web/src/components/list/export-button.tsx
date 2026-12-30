"use client";

import { FileSpreadsheetIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { apiErrorMessage } from "@/lib/api";
import {
  type Column,
  fetchAllRows,
  ListExportError,
  type ListFilters,
  type ListPage,
  type ListQuery,
} from "@/lib/list";

async function download<Row>(fileName: string, columns: readonly Column<Row>[], rows: readonly Row[]) {
  const { buildXlsx, XLSX_CONTENT_TYPE } = await import("@ticketya/shared/xlsx");
  const exported = columns.flatMap(({ excel, header, width }) => (excel ? [{ excel, header, width }] : []));
  const file = buildXlsx([
    { name: "Datos", columns: exported, rows: rows.map((row) => exported.map(({ excel }) => excel(row))) },
  ]);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([file as Uint8Array<ArrayBuffer>], { type: XLSX_CONTENT_TYPE }));
  link.download = `${fileName}.xlsx`;
  link.click();
  // Later, or some browsers cancel the download.
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** Downloads every row that matches the filters, not only the page on the screen. */
export function ExportButton<Row>({
  fileName,
  columns,
  rowKey,
  fetchPage,
  filters,
  latestFilters,
  disabled,
}: {
  fileName: string;
  columns: (filters: ListFilters) => readonly Column<Row>[];
  rowKey: (row: Row) => string;
  fetchPage: (query: ListQuery) => Promise<ListPage<Row>>;
  filters: ListFilters;
  /** The filters at the time of the click, which may be newer. */
  latestFilters: () => ListFilters;
  disabled: boolean;
}) {
  const [progress, setProgress] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ message: string; filters: string } | null>(null);
  // Other filters may not have the problem, such as too many rows.
  const error = failure?.filters === JSON.stringify(filters) ? failure.message : null;

  async function run() {
    const wanted = latestFilters();
    const fail = (message: string) => setFailure({ message, filters: JSON.stringify(wanted) });
    setFailure(null);
    setProgress("Exportando…");
    try {
      let rows: Row[];
      try {
        rows = await fetchAllRows(fetchPage, rowKey, wanted, (done, total) =>
          setProgress(`Exportando ${done} de ${total}…`),
        );
      } catch (error) {
        return fail(error instanceof ListExportError ? error.message : apiErrorMessage(error));
      }
      await download(fileName, columns(wanted), rows);
    } catch (error) {
      // A bug of ours: `apiErrorMessage` would blame the connection.
      console.error(error);
      fail("No se pudo crear el archivo. Es un error nuestro: avísanos.");
    } finally {
      setProgress(null);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      <Button variant="outline" onClick={run} disabled={disabled || progress !== null}>
        <FileSpreadsheetIcon /> <span aria-live="polite">{progress ?? "Exportar a Excel"}</span>
      </Button>
    </div>
  );
}
