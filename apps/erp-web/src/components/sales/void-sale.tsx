"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SalesDocument, SalesVoid } from "@ticketya/erp-api/schemas/sales-documents";
import { formatLimaDateTime, toLimaDateString } from "@ticketya/shared";
import { useEffect, useRef, useState } from "react";
import { ErrorState } from "@/components/common";
import { FormDialog, Section, TextField } from "@/components/form/fields";
import { useSave } from "@/components/form/save-dialog";
import { useWorkspace } from "@/components/shell/workspace";
import { RetrySending } from "@/components/sunat/retry-sending";
import { DOCUMENT_SENDING_KEY, useAttention } from "@/components/sunat/use-attention";
import { Button } from "@/components/ui/button";
import { parseResponse } from "@/lib/api";
import { documentNumber } from "@/lib/document-status";
import { text } from "@/lib/forms";
import { DOCUMENT_TYPES } from "@/lib/sales-document";
import {
  describeEffects,
  describeVoid,
  describeVoidAttempt,
  isVoidMoving,
  lastDayToVoid,
  mayVoid,
  whyNotVoid,
} from "@/lib/sales-void";
import { useSaveKey } from "@/lib/save-key";
import { creditNotesQuery, isSale } from "./credit-notes";
import { deliveriesQuery } from "./deliveries";
import { documentMovementsQuery } from "./document-movements";
import { FIRST_SEND_MS } from "./document-sending";
import { SendingAttempts } from "./sending-attempts";
import { readsSending } from "./use-sending";

/** Why it cannot be voided any more, or null. Undefined while it is not known. */
function useWhyNot(document: SalesDocument): string | null | undefined {
  const { api } = useWorkspace();
  const deliveries = useQuery(deliveriesQuery(api, document.id)).data;
  const notes = useQuery({ ...creditNotesQuery(api, document.id), enabled: isSale(document) }).data;
  if (!deliveries || !notes) return undefined;
  return whyNotVoid(document, { delivered: deliveries.length > 0, notes }, toLimaDateString(new Date()));
}

/** Asks SUNAT to void a factura or a boleta that the customer never got. Nothing where it cannot be. */
export function VoidSale({ document }: { document: SalesDocument }) {
  const { api, session } = useWorkspace();
  const whyNot = useWhyNot(document);
  const [open, setOpen] = useState(false);
  const moves = useQuery(documentMovementsQuery(api, document.id));
  const offered = mayVoid(session, document) && moves.data !== undefined && whyNot === null;
  return (
    <>
      {offered ? (
        <Button variant="outline" className="h-11 lg:h-8" onClick={() => setOpen(true)}>
          Anular
        </Button>
      ) : null}
      {/* It stays when the button goes: what was refused, or got no answer, must be read. */}
      {open ? (
        <AskDialog document={document} movedStock={(moves.data?.length ?? 0) > 0} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

/** Until when it can be voided, or why not, for whoever could do it. */
export function VoidLimit({ document }: { document: SalesDocument }) {
  const reason = useWhyNot(document);
  if (reason === undefined) return "—";
  if (!reason) return `Hasta el ${lastDayToVoid(document.issueDate)}`;
  return (
    <>
      {reason}
      <span className="block text-muted-foreground">Usa una nota de crédito.</span>
    </>
  );
}

function AskDialog({
  document,
  movedStock,
  onClose,
}: {
  document: SalesDocument;
  movedStock: boolean;
  onClose: () => void;
}) {
  const { api } = useWorkspace();
  const saveKey = useSaveKey();
  const effects = describeEffects(document, movedStock);
  const type = document.type === "boleta" ? DOCUMENT_TYPES.boleta : DOCUMENT_TYPES.factura;
  const save = useSave((data) => {
    const json = {
      reason: text(data, "reason"),
      // The box is required.
      notDelivered: true as const,
      goodsLeft: data.get("goodsLeft") === "yes",
    };
    return parseResponse(api["sales-documents"][":id"].void.$post({ param: { id: document.id }, json }, saveKey(json)));
  }, onClose);
  return (
    <FormDialog
      destructive
      title={`¿Anular la ${type.toLowerCase()} ${documentNumber(document)}?`}
      description="Se lo pedimos a SUNAT. Hasta que la anule, sigue valiendo, y no puedes imprimirla ni acreditarla."
      submitLabel="Pedir anulación"
      {...save}
    >
      <TextField
        name="reason"
        label="Motivo"
        // The notice of a boleta has no place for it.
        hint={`${document.type === "factura" ? "SUNAT lo lee" : "Queda en el historial"}. Por ejemplo: error en los datos del cliente.`}
        required
        maxLength={100}
        pattern="\s*\S.*\S.*\S\s*"
        title="Escribe al menos 3 letras."
      />
      {movedStock ? (
        <fieldset disabled={save.pending}>
          <legend className="font-medium text-sm">¿Los productos salieron del almacén?</legend>
          {[
            { value: "no", label: "No, nunca salieron" },
            { value: "yes", label: "Sí, y ya están de vuelta" },
          ].map(({ value, label }) => (
            <label key={value} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="radio" name="goodsLeft" value={value} required className="size-4 accent-primary" />
              {label}
            </label>
          ))}
        </fieldset>
      ) : null}
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          name="notDelivered"
          required
          disabled={save.pending}
          className="size-4 shrink-0 accent-primary"
        />
        El cliente no recibió este comprobante, ni impreso ni por otro medio
      </label>
      <div className="rounded-lg bg-muted px-3 py-2 text-sm">
        {effects.length > 0 ? (
          <>
            <p className="font-medium">Cuando SUNAT la anule</p>
            <ul className="mt-1 grid gap-0.5">
              {effects.map((effect) => (
                <li key={effect}>{effect}</li>
              ))}
            </ul>
          </>
        ) : null}
        <p className="mt-1 text-muted-foreground">
          Si el cliente ya la recibió o tiene los productos, usa una nota de crédito.
        </p>
      </div>
    </FormDialog>
  );
}

/** The last time somebody asked to void it, and how it goes with SUNAT. */
export function VoidProgress({ document, asked }: { document: SalesDocument; asked: SalesVoid }) {
  const { api, session } = useWorkspace();
  const { id } = document;
  const { status, reason, requestedAt } = asked;
  const client = useQueryClient();
  const reads = readsSending(session.roles);
  const query = useQuery({
    queryKey: [...DOCUMENT_SENDING_KEY, id, "void", requestedAt, status],
    queryFn: async () =>
      (await parseResponse(api["sales-documents"][":id"].void.sending.$get({ param: { id } }))).sending,
    enabled: reads,
    placeholderData: (before) => before,
    refetchInterval: ({ state }) =>
      isVoidMoving((state.data?.status as SalesVoid["status"] | undefined) ?? status) && state.dataUpdateCount < 20
        ? 10_000
        : false,
  });
  const newer = query.data && !query.isPlaceholderData && query.data.status !== status ? query.data.status : null;
  useEffect(() => {
    if (newer) client.invalidateQueries({ queryKey: ["sales-document", id] });
  }, [newer, id, client]);
  // Whoever learns it first, the stock, the debts and the lists change too.
  const before = useRef(status);
  useEffect(() => {
    if (status === "done" && before.current !== "done") client.invalidateQueries();
    before.current = status;
  }, [status, client]);
  const attention = useAttention(document.branchId).data?.sending;
  const sending = query.data?.paused ? "paused" : attention;
  const { title, help } = describeVoid(status, sending);
  const { nextTryAt = null, attempts = [] } = query.data ?? {};
  const waits = query.data !== undefined && sending === "on" && isVoidMoving(status);
  // While it is being sent, `nextTryAt` is only until when that may take.
  const busy = status === "sending" && nextTryAt !== null && Date.parse(nextTryAt) > Date.now();
  // Its first send goes out by itself in a moment. If it did not, the last day may be today.
  const firstSend =
    Date.now() - Date.parse(requestedAt) < FIRST_SEND_MS && !attempts.some(({ outcome }) => outcome !== null);
  const mayRetry = session.roles.includes("owner") && waits && !busy && !firstSend;
  return (
    <Section title="Anulación">
      <div className="grid gap-4 text-sm">
        <div role="status">
          <p className="font-medium">{title}</p>
          <p className="text-muted-foreground">{help}</p>
        </div>
        <p className="text-muted-foreground">
          Pedida el {formatLimaDateTime(requestedAt)}. Motivo: <span className="wrap-anywhere">{reason}</span>
          {waits && !busy && nextTryAt ? (
            <span className="block">Próximo intento: {formatLimaDateTime(nextTryAt)}.</span>
          ) : null}
        </p>
        {!reads ? null : query.data ? (
          <SendingAttempts
            label="Historial de la anulación"
            attempts={query.data.attempts}
            empty="Todavía no se envía."
            explain={describeVoidAttempt}
          />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={query.refetch} />
        ) : null}
        {mayRetry ? <RetrySending id={id} name={documentNumber(document)} what="void" /> : null}
      </div>
    </Section>
  );
}
