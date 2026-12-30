"use client";

import type { AuditLogResponse } from "@ticketya/erp-api/schemas/audit-log";
import { formatLimaDateTime, toLimaExcelSerial } from "@ticketya/shared";
import { useCallback, useMemo } from "react";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { parseResponse } from "@/lib/api";
import { type BranchNames, describeAction, describeChanges, ENTITIES } from "@/lib/audit-log";
import type { Column, ListQuery } from "@/lib/list";

type Entry = AuditLogResponse["entries"][number];

/** A deletion without data, like the logo's file. Any other: saved again with the same data. */
const noChanges = ({ action }: Entry) => (action.endsWith(".deleted") ? "Se eliminó" : "Sin cambios");

/** Excel says that a file with a longer cell is damaged. */
const EXCEL_CELL = 32_767;

const summary = (entry: Entry, branchNames: BranchNames) =>
  (
    describeChanges(entry, branchNames)
      .map(({ field, before, after }) => {
        if (entry.action.endsWith(".deleted")) return `${field}: ${before}`;
        if (entry.before === null || entry.action.endsWith(".restored")) return `${field}: ${after}`;
        return `${field}: ${before} → ${after}`;
      })
      .join("; ") || noChanges(entry)
  ).slice(0, EXCEL_CELL);

export function AuditLogList() {
  const { api, session, branches } = useWorkspace();
  const fetchPage = useCallback(
    async (query: ListQuery) => {
      const { entries, total } = await parseResponse(api["audit-log"].search.$post({ json: query }));
      return { rows: entries, total };
    },
    [api],
  );
  const columns = useMemo((): Column<Entry>[] => {
    const branchNames = Object.fromEntries(branches.map(({ id, name }) => [id, name]));
    const user = ({ userId }: Entry) => (userId === null ? "Sistema" : userId === session.user.id ? "Tú" : userId);
    return [
      {
        header: "Fecha y hora",
        cell: (entry) => <span className="tabular-nums">{formatLimaDateTime(entry.createdAt)}</span>,
        excel: (entry) => ({ type: "date", value: toLimaExcelSerial(entry.createdAt) }),
        width: 18,
      },
      // The file outlives the screen, so it never says "Tú".
      { header: "Usuario", cell: user, excel: (entry) => entry.userId ?? "Sistema", width: 24 },
      {
        header: "Acción",
        cell: (entry) => describeAction(entry.action, entry.entity),
        excel: (entry) => describeAction(entry.action, entry.entity),
        width: 24,
      },
      {
        header: "Cambios",
        cell: (entry) => <span className="block truncate">{summary(entry, branchNames)}</span>,
        excel: (entry) => summary(entry, branchNames),
        width: 60,
        className: "w-full max-w-0 min-w-56",
      },
      {
        header: "Detalle",
        cell: (entry) => <ChangesDialog entry={entry} user={user(entry)} branchNames={branchNames} />,
      },
    ];
  }, [session.user.id, branches]);

  return (
    <DataList
      queryKey={["audit-log"]}
      fetchPage={fetchPage}
      columns={columns}
      rowKey={(entry) => entry.id}
      search="Buscar un valor, como un nombre o un RUC"
      selects={{ entity: { label: "Datos", options: ENTITIES } }}
      dates
      exportName="historial-de-cambios"
      empty={{ title: "Todavía no hay cambios", description: "Aquí verás quién cambió cada dato, y cuándo." }}
    />
  );
}

function ChangesDialog({ entry, user, branchNames }: { entry: Entry; user: string; branchNames: BranchNames }) {
  const title = describeAction(entry.action, entry.entity);
  const changes = describeChanges(entry, branchNames);
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>Ver</DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {formatLimaDateTime(entry.createdAt)} · {user}
          </DialogDescription>
        </DialogHeader>
        {changes.length === 0 ? (
          <p>{noChanges(entry)}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Dato</TableHead>
                <TableHead>Antes</TableHead>
                <TableHead>Después</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {changes.map((change) => (
                <TableRow key={change.field}>
                  <TableCell className="font-medium">{change.field}</TableCell>
                  <TableCell className="whitespace-normal break-words">{change.before}</TableCell>
                  <TableCell className="whitespace-normal break-words">{change.after}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </DialogContent>
    </Dialog>
  );
}
