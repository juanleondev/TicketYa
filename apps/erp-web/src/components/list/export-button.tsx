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

/** Downloads every row that matches the filters, not only the page on the screen. */
export function ExportButton<Row>({
  fileName,
  columns,
  rowKey,
  fetchPage,
  filters,
  disabled,
}: {
  fileName: string;
  columns: readonly Column<Row>[];
  rowKey: (row: Row) => string;
  fetchPage: (query: ListQuery) => Promise<ListPage<Row>>;
  filters: ListFilters;
  disabled: boolean;
}) {
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setError(null);
    setProgress("Exportando…");
    try {
      const rows = await fetchAllRows(fetchPage, rowKey, filters, (done, total) =>
        setProgress(`Exportando ${done} de ${total}…`),
      );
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
    } catch (cause) {
      setError(cause instanceof ListExportError ? cause.message : apiErrorMessage(cause));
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
