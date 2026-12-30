"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { AuditLogResponse } from "@ticketya/erp-api/schemas/audit-log";
import { formatLimaDateTime, toLimaExcelSerial } from "@ticketya/shared";
import { useCallback, useMemo } from "react";
import { DataList } from "@/components/list/data-list";
import { USER_NAMES, useUserNames } from "@/components/sales/user-names";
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
import { describeAction, describeChanges, ENTITIES, type Names } from "@/lib/audit-log";
import type { Column, ListQuery } from "@/lib/list";

type Entry = AuditLogResponse["entries"][number] & { names: Names };

/** A deletion without data, like the logo's file. Any other: saved again with the same data. */
const noChanges = ({ action }: Entry) => (action.endsWith(".deleted") ? "Se eliminó" : "Sin cambios");

/** Excel says that a file with a longer cell is damaged. */
const EXCEL_CELL = 32_767;

const summary = (entry: Entry) =>
  (
    describeChanges(entry, entry.names)
      .map(({ field, before, after }) => {
        if (entry.action.endsWith(".deleted")) return `${field}: ${before}`;
        if (entry.before === null || entry.action.endsWith(".restored")) return `${field}: ${after}`;
        return `${field}: ${before} → ${after}`;
      })
      .join("; ") || noChanges(entry)
  ).slice(0, EXCEL_CELL);

type UserNames = ReturnType<typeof useUserNames>;

/** Those who left the business have no name any more: their id still tells one from another. */
const userOf = (names: UserNames, id: string | null) => (id === null ? "Sistema" : (names[id] ?? id));

const columnsOf = (users: UserNames, me: string): Column<Entry>[] => {
  const user = ({ userId }: Entry) => (userId === me ? "Tú" : userOf(users, userId));
  return [
    {
      header: "Fecha y hora",
      cell: (entry) => <span className="tabular-nums">{formatLimaDateTime(entry.createdAt)}</span>,
      excel: (entry) => ({ type: "date", value: toLimaExcelSerial(entry.createdAt) }),
      width: 18,
    },
    // The file outlives the screen, so it never says "Tú".
    { header: "Usuario", cell: user, excel: ({ userId }) => userOf(users, userId), width: 24 },
    {
      header: "Acción",
      cell: (entry) => describeAction(entry.action, entry.entity),
      excel: (entry) => describeAction(entry.action, entry.entity),
      width: 24,
    },
    {
      header: "Cambios",
      cell: (entry) => <span className="block truncate">{summary(entry)}</span>,
      excel: summary,
      width: 60,
      className: "w-full max-w-0 min-w-56",
    },
    {
      header: "Detalle",
      cell: (entry) => <ChangesDialog entry={entry} user={user(entry)} />,
    },
  ];
};

export function AuditLogList() {
  const { api, session } = useWorkspace();
  const users = useUserNames();
  const fetchPage = useCallback(
    async (query: ListQuery) => {
      const { entries, names, total } = await parseResponse(api["audit-log"].search.$post({ json: query }));
      return { rows: entries.map((entry) => ({ ...entry, names })), total };
    },
    [api],
  );
  const queryClient = useQueryClient();
  const columns = useMemo(() => columnsOf(users, session.user.id), [users, session.user.id]);
  // Those of now: the names may have arrived after the button was drawn.
  const excelColumns = useCallback(
    () => columnsOf(queryClient.getQueryData<UserNames>(USER_NAMES) ?? users, session.user.id),
    [queryClient, users, session.user.id],
  );

  return (
    <DataList
      queryKey={["audit-log"]}
      fetchPage={fetchPage}
      columns={columns}
      excelColumns={excelColumns}
      rowKey={(entry) => entry.id}
      search="Buscar un valor, como un nombre o un RUC"
      selects={{ entity: { label: "Datos", options: ENTITIES } }}
      dates
      exportName="historial-de-cambios"
      empty={{ title: "Todavía no hay cambios", description: "Aquí verás quién cambió cada dato, y cuándo." }}
    />
  );
}

function ChangesDialog({ entry, user }: { entry: Entry; user: string }) {
  const title = describeAction(entry.action, entry.entity);
  const changes = describeChanges(entry, entry.names);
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
