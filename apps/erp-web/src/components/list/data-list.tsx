"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Fragment, type ReactNode, Suspense } from "react";
import { EmptyState, ErrorState } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type Column, type ListFilters, type ListPage, type ListQuery, PAGE_SIZE } from "@/lib/list";
import { cn } from "@/lib/utils";
import { ExportButton } from "./export-button";
import { DateFilter, SearchFilter, SelectFilter, type SelectFilterProps } from "./list-filters";
import { useListState } from "./use-list-state";

interface DataListProps<Row> {
  /**
   * Identifies the data in the cache. Add whatever else decides which rows are shown, such as the
   * branch: `["stock", branchFilter?.branchId ?? "all"]`.
   */
  queryKey: readonly string[];
  fetchPage: (query: ListQuery) => Promise<ListPage<Row>>;
  columns: readonly Column<Row>[];
  rowKey: (row: Row) => string;
  /** What the search looks in: "Buscar por nombre o RUC". It arrives as `q`: send it in a body, except for products. */
  search?: string;
  /** Lists of options, by the name of their filter in the API. */
  selects?: Readonly<Record<string, SelectFilterProps>>;
  /** Filters that need more than a list of options, by their name in the API. `value` is empty without one. */
  fields?: Readonly<Record<string, (value: string, onChange: (value: string) => void) => ReactNode>>;
  /** Adds the days "Desde" and "Hasta", which arrive as `from` and `to`. */
  dates?: boolean;
  /** The columns of the Excel, when they depend on the filters. Called once the rows have arrived. */
  excelColumns?: (filters: ListFilters) => readonly Column<Row>[];
  /** Name of the Excel file, without extension. */
  exportName: string;
  /** When there is nothing at all, without filters. */
  empty: { title: string; description?: string; action?: ReactNode };
}

/** The list of every ERP screen: search, filters, pages and Excel, with all its states. */
export function DataList<Row>(props: DataListProps<Row>) {
  // `useSearchParams` needs a boundary in pages that are built beforehand.
  return (
    <Suspense fallback={<LoadingRows />}>
      <DataListContent {...props} />
    </Suspense>
  );
}

function DataListContent<Row>({
  queryKey,
  fetchPage,
  columns,
  rowKey,
  search,
  selects = {},
  fields = {},
  dates = false,
  excelColumns = () => columns,
  exportName,
  empty,
}: DataListProps<Row>) {
  const names = [...Object.keys(selects), ...Object.keys(fields), ...(dates ? ["from", "to"] : [])];
  const source = JSON.stringify(queryKey);
  const { filters, latestFilters, resetKey, page, setPage, setFilter, setSearch, clearFilters } = useListState(
    names,
    source,
  );
  const filtered = Object.keys(filters).length > 0;
  const wrongDates = Boolean(filters.from && filters.to && filters.from > filters.to);

  const list = useQuery({
    queryKey: ["list", source, filters, page],
    queryFn: async () => ({
      ...(await fetchPage({ ...filters, page: String(page), pageSize: String(PAGE_SIZE) })),
      // The rows on the screen are still of the previous page while the next one loads.
      page,
    }),
    enabled: !wrongDates,
    // Keeps the rows while the next ones load, but never those of another branch.
    placeholderData: (previous, query) => (query?.queryKey[1] === source ? previous : undefined),
  });
  const total = list.data?.total ?? 0;

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Fragment key={resetKey}>
          {search ? <SearchFilter label={search} onChange={setSearch} /> : null}
          {Object.entries(selects).map(([name, select]) => (
            <SelectFilter
              key={name}
              {...select}
              value={filters[name] ?? ""}
              onChange={(value) => setFilter(name, value)}
            />
          ))}
          {Object.entries(fields).map(([name, field]) => (
            <Fragment key={name}>{field(latestFilters()[name] ?? "", (value) => setFilter(name, value))}</Fragment>
          ))}
          {dates ? (
            <>
              <DateFilter label="Desde" initial={latestFilters().from} onChange={(day) => setFilter("from", day)} />
              <DateFilter label="Hasta" initial={latestFilters().to} onChange={(day) => setFilter("to", day)} />
            </>
          ) : null}
        </Fragment>
        {filtered ? (
          <Button variant="ghost" onClick={clearFilters}>
            Quitar filtros
          </Button>
        ) : null}
        <div className="ml-auto">
          <ExportButton
            fileName={exportName}
            columns={excelColumns}
            rowKey={rowKey}
            fetchPage={fetchPage}
            filters={filters}
            latestFilters={latestFilters}
            disabled={wrongDates || (total === 0 && !list.isPlaceholderData)}
          />
        </div>
      </div>
      {content()}
    </div>
  );

  function content() {
    if (wrongDates) return <EmptyState title="Revisa las fechas" description="«Desde» es posterior a «Hasta»." />;
    // Rows that could not be refreshed may be out of date: say so instead of showing them.
    if (list.isError) return <ErrorState error={list.error} onRetry={list.refetch} />;
    // Having no rows is the answer of the previous filters, not of the ones being loaded.
    if (!list.data || (list.isPlaceholderData && total === 0)) return <LoadingRows />;
    if (total === 0) {
      return (
        <>
          {list.data.notice}
          {filtered ? (
            <EmptyState title="No hay resultados" description="Prueba con otra búsqueda o quita los filtros." />
          ) : (
            <EmptyState {...empty} />
          )}
        </>
      );
    }
    const { rows } = list.data;
    const shown = columns.flatMap(({ cell, ...column }) => (cell ? [{ ...column, cell }] : []));
    const pages = Math.ceil(total / PAGE_SIZE);
    const first = (list.data.page - 1) * PAGE_SIZE + 1;
    return (
      <>
        {list.data.notice}
        {list.data.summary ? (
          <div
            className={cn("transition-opacity", list.isPlaceholderData && "opacity-60")}
            aria-busy={list.isPlaceholderData}
          >
            {list.data.summary}
          </div>
        ) : null}
        <div
          className={cn(
            "overflow-hidden rounded-xl border bg-card shadow-sm transition-opacity",
            list.isPlaceholderData && "opacity-60",
          )}
          aria-busy={list.isPlaceholderData}
        >
          <Table>
            <TableHeader>
              <TableRow>
                {shown.map(({ header, className }) => (
                  <TableHead key={header} className={cn("px-3", className)}>
                    {header}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={rowKey(row)}>
                  {shown.map(({ header, cell, className }) => (
                    <TableCell key={header} className={cn("px-3", className)}>
                      {cell(row)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <nav aria-label="Páginas" className="flex items-center justify-between gap-3 text-sm">
          <p className="text-muted-foreground tabular-nums" aria-live="polite">
            {rows.length > 0
              ? `${first} a ${first + rows.length - 1} de ${total.toLocaleString("es-PE")}`
              : "Esta página ya no tiene filas."}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" disabled={page <= 1} onClick={() => setPage(Math.min(page - 1, pages))}>
              <ChevronLeftIcon /> Anterior
            </Button>
            <Button variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Siguiente <ChevronRightIcon />
            </Button>
          </div>
        </nav>
      </>
    );
  }
}

function LoadingRows() {
  return (
    <div className="grid gap-2" role="status" aria-label="Cargando">
      {["a", "b", "c", "d", "e", "f"].map((row) => (
        <Skeleton key={row} className="h-10 w-full" />
      ))}
    </div>
  );
}
