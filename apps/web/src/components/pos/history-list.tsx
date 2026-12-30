"use client";

import { computeSaleNoteTotals, formatLimaDateTime, formatPEN, formatSaleNoteNumber } from "@ticketya/shared";
import { useLiveQuery } from "dexie-react-hooks";
import { CircleAlert, CircleCheck, CircleSlash, Clock, LoaderCircle, Printer, ReceiptText, Share2 } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { DocumentStateBadge } from "@/components/sale-document-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useDeviceRegistration } from "@/lib/device";
import { type LocalSaleNote, localDb } from "@/lib/local-db";
import { customerDocLabel } from "@/lib/pos/customer";
import { documentLabel } from "@/lib/pos/document";
import { useBootstrap } from "@/lib/pos/hooks";
import { canPrint, type NoteDocument, useNoteDocuments, voidOf } from "@/lib/pos/note-documents";
import { documentNotice, documentNumber } from "@/lib/sale-document";
import { OtherRegisterNotice } from "./other-register-notice";
import { PrintDocumentButton } from "./print-document-button";
import { usePrintNote } from "./print-provider";
import { ResendButton } from "./resend-button";
import { ShareDocumentDialog, type SharedDocument } from "./share-document-dialog";

type StatusFilter = "all" | LocalSaleNote["syncStatus"];

const PAGE_SIZE = 50;

const STATUS: Record<LocalSaleNote["syncStatus"], { label: string; icon: typeof Clock; className: string }> = {
  pending: { label: "Pendiente", icon: Clock, className: "bg-warning/15 text-warning" },
  synced: { label: "Sincronizada", icon: CircleCheck, className: "bg-success/10 text-success" },
  rejected: { label: "Rechazada", icon: CircleAlert, className: "bg-destructive/10 text-destructive" },
  held: { label: "Por revisar", icon: CircleAlert, className: "bg-warning/15 text-warning" },
  discarded: { label: "Descartada", icon: CircleSlash, className: "bg-muted text-muted-foreground" },
};

/** What an administrator has to do, or did, with a sale whose number was repeated. */
const REPEATED: Partial<Record<LocalSaleNote["syncStatus"], string>> = {
  held: "Otra venta ya tiene este número. Está guardada en el panel, en Ventas por revisar, y no suma en los totales hasta que un administrador la registre.",
  discarded:
    "Un administrador la descartó porque era la misma venta que otra. Sigue guardada en el panel y no suma en los totales.",
};

function parseFilter(value: string | null): StatusFilter {
  return value !== null && Object.hasOwn(STATUS, value) ? (value as LocalSaleNote["syncStatus"]) : "all";
}

/**
 * Notes issued on this device (newest first) with their sync status and
 * reprint. `?status=rejected` (linked from the sync indicator) preselects the filter.
 */
export function HistoryList() {
  const statusParam = useSearchParams().get("status");
  const [filter, setFilter] = useState<StatusFilter>(() => parseFilter(statusParam));
  const [limit, setLimit] = useState(PAGE_SIZE);

  useEffect(() => {
    setFilter(parseFilter(statusParam));
    setLimit(PAGE_SIZE);
  }, [statusParam]);
  const print = usePrintNote();
  /** Here and not in its row: a filter takes the row away when the note is sent, and the link would be lost. */
  const [sharing, setSharing] = useState<SharedDocument | null>(null);

  // One extra row tells whether there is more to show.
  const notes = useLiveQuery(
    () =>
      filter === "all"
        ? localDb.saleNotes
            .orderBy("issuedAt")
            .reverse()
            .limit(limit + 1)
            .toArray()
        : localDb.saleNotes
            .where("syncStatus")
            .equals(filter)
            .reverse()
            .sortBy("issuedAt")
            .then((rows) => rows.slice(0, limit + 1)),
    [filter, limit],
  );

  const visible = notes?.slice(0, limit);
  const documents = useNoteDocuments(visible ?? [], useDeviceRegistration()?.registerId);
  const hasMore = (notes?.length ?? 0) > limit;

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-4 p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-semibold text-2xl">Historial de notas</h1>
          <p className="text-muted-foreground text-sm">Notas emitidas en este dispositivo.</p>
        </div>
        <div className="grid gap-1 text-sm">
          <Label htmlFor="history-status" className="text-muted-foreground">
            Estado
          </Label>
          <NativeSelect
            id="history-status"
            className="[&_select]:h-11 [&_select]:text-base"
            value={filter}
            onChange={(event) => {
              const next = parseFilter(event.target.value);
              setFilter(next);
              setLimit(PAGE_SIZE);
              // Shallow URL update: works offline, no server round trip.
              window.history.replaceState(null, "", next === "all" ? "/pos/history" : `/pos/history?status=${next}`);
            }}
          >
            <NativeSelectOption value="all">Todas</NativeSelectOption>
            <NativeSelectOption value="pending">Pendientes</NativeSelectOption>
            <NativeSelectOption value="synced">Sincronizadas</NativeSelectOption>
            <NativeSelectOption value="rejected">Rechazadas</NativeSelectOption>
            <NativeSelectOption value="held">Por revisar</NativeSelectOption>
            <NativeSelectOption value="discarded">Descartadas</NativeSelectOption>
          </NativeSelect>
        </div>
      </div>

      <OtherRegisterNotice />

      {visible === undefined ? (
        <p className="flex items-center gap-2 text-muted-foreground">
          <LoaderCircle className="size-5 animate-spin" aria-hidden />
          Cargando notas…
        </p>
      ) : visible.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-10 text-center text-muted-foreground">
          <ReceiptText className="size-10" aria-hidden />
          <p>{filter === "all" ? "Aún no se emitieron notas en este dispositivo." : "No hay notas con este estado."}</p>
        </div>
      ) : (
        <ul className="grid gap-2">
          {visible.map((note) => (
            <HistoryRow
              key={note.id}
              note={note}
              document={documents.get(note.id)}
              onReprint={() => print(note)}
              onShare={setSharing}
            />
          ))}
        </ul>
      )}

      {hasMore && (
        <Button variant="outline" className="h-12 self-center px-6" onClick={() => setLimit(limit + PAGE_SIZE)}>
          Ver más
        </Button>
      )}

      {sharing && <ShareDocumentDialog shared={sharing} onClose={() => setSharing(null)} />}
    </main>
  );
}

/** The number and state of the boleta or factura. Until there is news of it, only that it was asked for. */
function DocumentLine({ note, entry }: { note: LocalSaleNote; entry: NoteDocument | undefined }) {
  if (!note.requestedDocument) return null;
  const document = entry?.document;
  if (!document) return <Badge variant="outline">{documentLabel(note.requestedDocument)} pedida</Badge>;
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-sm">
      {documentLabel(document.type)}
      {documentNumber(document) && <span className="font-mono">{documentNumber(document)}</span>}
      <DocumentStateBadge state={document.state} />
    </span>
  );
}

function HistoryRow({
  note,
  document: entry,
  onReprint,
  onShare,
}: {
  note: LocalSaleNote;
  document: NoteDocument | undefined;
  onReprint: () => void;
  onShare: (shared: SharedDocument) => void;
}) {
  const { total } = computeSaleNoteTotals(note.items, note.discount);
  const status = STATUS[note.syncStatus];
  // Without it no document will ever come.
  const hasErp = Boolean(useBootstrap()?.documents);
  const StatusIcon = status.icon;
  const { customer, requestedDocument } = note;
  const device = useDeviceRegistration();
  const notice = entry?.document && documentNotice({ ...entry.document, void: voidOf(entry) });

  return (
    <li className="grid gap-2 rounded-xl border bg-card p-4 sm:grid-cols-[minmax(16rem,1fr)_auto] sm:items-center">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono font-semibold">{formatSaleNoteNumber(note.series, note.number)}</span>
          <Badge className={status.className}>
            <StatusIcon aria-hidden />
            {status.label}
          </Badge>
          {entry?.voided && <Badge variant="destructive">Nota anulada</Badge>}
          <DocumentLine note={note} entry={entry} />
        </div>
        <p className="text-muted-foreground text-sm">
          {formatLimaDateTime(note.issuedAt)}
          {note.printInfo?.sellerName && ` · ${note.printInfo.sellerName}`}
          {` · ${note.items.length} ${note.items.length === 1 ? "ítem" : "ítems"}`}
          {customer?.name && ` · ${customer.name}`}
          {!customer?.name && customer?.docNumber && ` · ${customerDocLabel(customer.docType)} ${customer.docNumber}`}
        </p>
        {notice && (
          <p className="text-muted-foreground text-sm" role="note">
            {notice}
          </p>
        )}
        {entry?.document?.creditNotes.map((credit) => (
          <p key={documentNumber(credit)} className="text-muted-foreground text-sm" role="note">
            Nota de crédito <span className="font-mono">{documentNumber(credit)}</span> por {formatPEN(credit.amount)}
            {credit.state === "pending" ? ". SUNAT todavía no responde." : null}
          </p>
        ))}
        {note.syncStatus === "rejected" && note.rejectReason && (
          <p className="text-destructive text-sm" role="note">
            Motivo: {note.rejectReason}
          </p>
        )}
        {REPEATED[note.syncStatus] && (
          <p className="text-muted-foreground text-sm" role="note">
            {REPEATED[note.syncStatus]}
            {device && device.registerId !== note.registerId
              ? " Es de otra caja: lo que se decida se verá aquí cuando esa caja vuelva a activarse en este equipo."
              : ""}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 sm:justify-end">
        <span className="font-semibold text-lg tabular-nums">{formatPEN(total)}</span>
        <ResendButton
          type="sale_note.push"
          record={note}
          summary={`${formatSaleNoteNumber(note.series, note.number)} · ${formatPEN(total)} · ${formatLimaDateTime(note.issuedAt)}`}
        />
        {requestedDocument && canPrint(entry) && (
          <>
            <PrintDocumentButton
              note={{ ...note, requestedDocument }}
              type={entry?.document?.type ?? requestedDocument}
            />
            {hasErp && (
              <Button
                variant="outline"
                className="h-11 px-4"
                onClick={() =>
                  onShare({
                    note,
                    type: entry?.document?.type ?? requestedDocument,
                    number: entry?.document ? documentNumber(entry.document) : null,
                  })
                }
              >
                <Share2 aria-hidden />
                Enviar {documentLabel(entry?.document?.type ?? requestedDocument).toLowerCase()}
              </Button>
            )}
          </>
        )}
        {/* A copy of a void sale would look like a good one. */}
        {!entry?.voided && (
          <Button variant="outline" className="h-11 px-4" onClick={onReprint}>
            <Printer aria-hidden />
            {requestedDocument ? "Reimprimir nota" : "Reimprimir"}
          </Button>
        )}
      </div>
    </li>
  );
}
