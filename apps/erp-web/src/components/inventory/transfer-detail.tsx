"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CountedProducts } from "@ticketya/erp-api/schemas/fields";
import type {
  CancelTransferRequest,
  ReceiveTransferRequest,
  TransferDetail as Transfer,
} from "@ticketya/erp-api/schemas/stock-transfers";
import { formatLimaDateTime } from "@ticketya/shared";
import Link from "next/link";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { z } from "zod";
import { EmptyState, ErrorState, PageHeader } from "@/components/common";
import { AmountInput } from "@/components/form/amount-input";
import { Field, FormDialog, FormError, SaveButton, TextField } from "@/components/form/fields";
import { moveWithKeys } from "@/components/form/form-keys";
import { useLeaveGuard } from "@/components/form/leave-guard";
import { useWorkspace } from "@/components/shell/workspace";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { parseAmount } from "@/lib/amounts";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { DOCUMENT_STATUSES, documentNumber } from "@/lib/document-status";
import { text } from "@/lib/forms";
import { useSaveKey } from "@/lib/save-key";
import { formatQuantity, isNegative } from "@/lib/stock";
import { canMoveStock, checkQuantity, describeEnd, differenceOf, lacksGuide, type TransferLine } from "@/lib/transfers";
import { cn } from "@/lib/utils";
import { BackLink } from "./back-link";
import { CountedProductsDialog, countedProductsOf } from "./counted-products";
import { refreshStock, type Shortage, shortagesKey } from "./refresh-stock";
import { TransferStatus } from "./transfer-status";

export function TransferDetail({ id }: { id: string }) {
  const { api } = useWorkspace();
  const isId = z.uuid().safeParse(id).success;
  const query = useQuery({
    queryKey: ["transfer", id.toLowerCase()],
    queryFn: async () => (await parseResponse(api["stock-transfers"][":id"].$get({ param: { id } }))).transfer,
    enabled: isId,
  });
  return (
    <>
      <BackLink href="/inventory/transfers">Traslados</BackLink>
      {content()}
    </>
  );

  function content() {
    if (!isId || apiErrorStatus(query.error) === 404) {
      return <EmptyState title="No encontramos este traslado" description="Puede que sea de sucursales que no ves." />;
    }
    // With data, above it: a refresh that fails must not lose what is being typed.
    if (!query.data) {
      if (query.isError) return <ErrorState error={query.error} onRetry={query.refetch} />;
      return <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;
    }
    return (
      <>
        {query.isError ? (
          <div className="mb-4">
            <ErrorState error={query.error} onRetry={query.refetch} />
          </div>
        ) : null}
        <TransferData transfer={query.data} />
      </>
    );
  }
}

function TransferData({ transfer }: { transfer: Transfer }) {
  const { session, branch, readOnly } = useWorkspace();
  const shortages = useQueryClient().getQueryData<Shortage[]>(shortagesKey(transfer.id)) ?? [];
  const [receiving, setReceiving] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const { number, status, from, to } = transfer;
  const waiting = status === "sent" && canMoveStock(session.roles);
  // They may only read in the branch they are in.
  const works = (id: string) => !readOnly && branch?.id === id;
  const [arrivesHere, leftHere] = [works(to.branch.id), works(from.branch.id)];
  return (
    <>
      <PageHeader
        title={`Traslado N.º ${number}`}
        actions={
          <>
            {waiting && leftHere && lacksGuide(transfer) ? (
              <Link
                href={`/inventory/transfers/${transfer.id}/guide`}
                className={buttonVariants({ variant: "outline", size: "lg", className: "h-11 lg:h-9" })}
              >
                Emitir guía
              </Link>
            ) : null}
            {waiting && leftHere && !receiving ? (
              <Button variant="outline" size="lg" className="h-11 lg:h-9" onClick={() => setCancelling(true)}>
                Anular
              </Button>
            ) : null}
            {waiting && arrivesHere && !receiving ? (
              <Button size="lg" className="h-11 lg:h-9" onClick={() => setReceiving(true)}>
                Recibir
              </Button>
            ) : null}
          </>
        }
      />
      <dl className="mb-6 grid gap-4 rounded-xl border bg-card p-4 text-sm sm:grid-cols-2 md:p-6 lg:grid-cols-4">
        <Fact label="Estado">
          <TransferStatus transfer={transfer} />
        </Fact>
        <Fact label="Sale de">
          {describeEnd(from)}
          <span className="block text-muted-foreground tabular-nums">{formatLimaDateTime(transfer.sentAt)}</span>
        </Fact>
        <Fact label="Llega a">
          {describeEnd(to)}
          {transfer.receivedAt ? (
            <span className="block text-muted-foreground tabular-nums">{formatLimaDateTime(transfer.receivedAt)}</span>
          ) : null}
        </Fact>
        {transfer.guide ? (
          <Fact label="Guía">
            <Link
              href={`/despatch-guides/${transfer.guide.id}`}
              className="text-primary tabular-nums underline-offset-4 hover:underline"
            >
              {documentNumber(transfer.guide)}
            </Link>
            <span className="block text-muted-foreground">{DOCUMENT_STATUSES[transfer.guide.status]}</span>
          </Fact>
        ) : null}
        {transfer.note ? <Fact label="Nota">{transfer.note}</Fact> : null}
        {transfer.receivedNote ? <Fact label="Nota de quien recibió">{transfer.receivedNote}</Fact> : null}
        {transfer.cancelledAt ? (
          <Fact label="Se anuló">
            {transfer.cancelReason}
            <span className="block text-muted-foreground tabular-nums">{formatLimaDateTime(transfer.cancelledAt)}</span>
          </Fact>
        ) : null}
      </dl>
      {shortages.length > 0 && transfer.status !== "cancelled" ? (
        <Alert className="mb-4">
          <AlertTitle>{from.warehouse.name} quedó en negativo</AlertTitle>
          <AlertDescription>
            <p>El traslado salió igual. Revisa cuánto hay en realidad de:</p>
            <ul className="mt-1 tabular-nums">
              {shortages.map(({ productId, balance }) => (
                <li key={productId}>
                  {transfer.lines.find((line) => line.product.id === productId)?.product.name}:{" "}
                  {formatQuantity(balance)}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      {waiting && !arrivesHere && !receiving ? (
        <p className="mb-4 text-muted-foreground text-sm">
          Está en camino. Se recibe desde la sucursal {to.branch.name}
          {leftHere ? "" : `, y se anula desde ${from.branch.name}`}.
        </p>
      ) : null}
      {receiving && status === "sent" ? (
        <ReceiveForm transfer={transfer} here={arrivesHere} onClose={() => setReceiving(false)} />
      ) : (
        <Lines transfer={transfer} />
      )}
      {cancelling ? <CancelDialog transfer={transfer} onClose={() => setCancelling(false)} /> : null}
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words">{children}</dd>
    </div>
  );
}

function ProductName({ product }: Pick<TransferLine, "product">) {
  return (
    <div className="min-w-48 flex-1">
      <Link
        href={`/inventory/stock/${product.id}`}
        className="font-medium text-primary underline-offset-4 hover:underline"
      >
        {product.name}
      </Link>
      <p className="text-muted-foreground text-sm tabular-nums">{product.code}</p>
    </div>
  );
}

const Difference = ({ value }: { value: string | null }) =>
  value === null || value === "0" ? null : (
    <p className={cn("text-sm tabular-nums", isNegative(value) ? "text-destructive" : "text-warning")}>
      {isNegative(value) ? "Faltó" : "Sobró"} {formatQuantity(value.replace("-", ""))}
    </p>
  );

function Lines({ transfer: { lines } }: { transfer: Transfer }) {
  return (
    <ul aria-label="Productos" className="divide-y rounded-xl border bg-card px-4 md:px-6">
      {lines.map(({ id, product, quantity, receivedQuantity }) => (
        <li key={id} className="flex flex-wrap items-start gap-x-6 gap-y-2 py-3">
          <ProductName product={product} />
          <div className="text-right tabular-nums">
            <p>
              Se envió {formatQuantity(quantity)} {product.unit}
            </p>
            {receivedQuantity === null ? null : (
              <p className="text-muted-foreground text-sm">Llegó {formatQuantity(receivedQuantity)}</p>
            )}
            <Difference value={differenceOf(quantity, receivedQuantity)} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** What arrived of each product. It starts with what was sent, which is the usual. */
function ReceiveForm({ transfer, here, onClose }: { transfer: Transfer; here: boolean; onClose: () => void }) {
  const { api } = useWorkspace();
  const client = useQueryClient();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const keyOf = useSaveKey();
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [attempts, setAttempts] = useState(0);
  const receivedOf = (line: TransferLine) => typed[line.id] ?? parseAmount(line.quantity, "quantity") ?? line.quantity;
  const differs = transfer.lines.some((line) => differenceOf(line.quantity, receivedOf(line)) !== "0");
  const noteError = attempts > 0 && differs && !note.trim() ? "Escribe qué pasó con lo que no coincide." : undefined;

  // What was sent, waiting for them to say whether a count already saw it.
  const [asking, setAsking] = useState<{ json: ReceiveTransferRequest; counted: CountedProducts } | null>(null);
  const receive = useMutation({
    mutationFn: (json: ReceiveTransferRequest) =>
      parseResponse(api["stock-transfers"][":id"].receive.$post({ param: { id: transfer.id }, json }, keyOf(json))),
    onError: (error, json) => {
      const counted = countedProductsOf(error);
      if (counted) setAsking({ json, counted });
    },
    // Also when it fails: someone else may have received it, or only the answer was lost.
    onSettled: () => refreshStock(client),
  });
  const guard = useLeaveGuard((Object.keys(typed).length > 0 || note !== "") && !receive.isSuccess);
  useEffect(() => {
    if (attempts > 0) form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [attempts]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (receive.isPending || receive.isSuccess || !here) return;
    setAttempts((count) => count + 1);
    if (transfer.lines.some((line) => checkQuantity(receivedOf(line), { zero: true }))) return;
    if (differs && !note.trim()) return;
    receive.mutate({
      lines: transfer.lines.map((line) => ({
        id: line.id,
        receivedQuantity: parseAmount(receivedOf(line), "quantity") ?? "",
      })),
      note: note.trim() || null,
    });
  }

  return (
    <>
      <form ref={form} onSubmit={submit} onKeyDown={moveWithKeys} noValidate>
        <fieldset
          disabled={receive.isPending || receive.isSuccess}
          className="grid gap-4 rounded-xl border bg-card p-4 md:p-6"
        >
          <div>
            <h2 className="font-semibold text-lg">¿Cuánto llegó?</h2>
            <p className="text-muted-foreground text-sm">Cuenta cada producto y cambia lo que no coincida.</p>
          </div>
          <ul className="divide-y">
            {transfer.lines.map((line) => {
              const inputId = `${id}-${line.id}`;
              const error = attempts > 0 ? checkQuantity(receivedOf(line), { zero: true }) : null;
              return (
                <li
                  key={line.id}
                  className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0"
                >
                  <div className="min-w-48 flex-1">
                    <label htmlFor={inputId} className="font-medium">
                      {line.product.name}
                    </label>
                    <p className="text-muted-foreground text-sm tabular-nums">
                      {line.product.code} · Se envió {formatQuantity(line.quantity)} {line.product.unit}
                    </p>
                    <Difference value={differenceOf(line.quantity, receivedOf(line))} />
                    {error ? (
                      <p id={`${inputId}-error`} role="alert" className="text-destructive text-sm">
                        {error}
                      </p>
                    ) : null}
                  </div>
                  <AmountInput
                    kind="quantity"
                    id={inputId}
                    className="h-11 w-32"
                    value={receivedOf(line)}
                    onChange={(value) => {
                      receive.reset();
                      setTyped((current) => ({ ...current, [line.id]: value }));
                    }}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `${inputId}-error` : undefined}
                  />
                </li>
              );
            })}
          </ul>
          <Field
            label={differs ? "¿Qué pasó con lo que no coincide?" : "Nota (opcional)"}
            htmlFor={`${id}-note`}
            error={noteError}
          >
            <Input
              id={`${id}-note`}
              className="h-11 lg:h-9"
              autoComplete="off"
              maxLength={500}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              aria-invalid={noteError ? true : undefined}
              aria-describedby={noteError ? `${id}-note-error` : undefined}
            />
          </Field>
          <FormError error={asking ? null : receive.error} />
          <div className="flex flex-wrap items-center justify-end gap-3">
            {here ? null : (
              <p className="text-sm text-warning">Vuelve a la sucursal {transfer.to.branch.name} para recibirlo.</p>
            )}
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="h-11 lg:h-9"
              onClick={() => guard.ask(onClose)}
            >
              Cancelar
            </Button>
            <SaveButton pending={receive.isPending || receive.isSuccess} disabled={!here}>
              Confirmar lo que llegó
            </SaveButton>
          </div>
        </fieldset>
        {guard.dialog}
      </form>
      {asking ? (
        <CountedProductsDialog
          counted={asking.counted}
          question="¿Ya había llegado cuando lo contaron?"
          pending={receive.isPending || receive.isSuccess}
          error={countedProductsOf(receive.error) ? null : receive.error}
          submitLabel="Confirmar lo que llegó"
          onAnswer={(answer) => receive.mutate({ ...asking.json, ...answer }, { onSuccess: () => setAsking(null) })}
          onClose={() => {
            setAsking(null);
            receive.reset();
          }}
        />
      ) : null}
    </>
  );
}

function CancelDialog({ transfer, onClose }: { transfer: Transfer; onClose: () => void }) {
  const { api } = useWorkspace();
  const client = useQueryClient();
  const keyOf = useSaveKey();
  const [reason, setReason] = useState("");
  const [asking, setAsking] = useState<{ json: CancelTransferRequest; counted: CountedProducts } | null>(null);
  const cancel = useMutation({
    mutationFn: (json: CancelTransferRequest) =>
      parseResponse(api["stock-transfers"][":id"].cancel.$post({ param: { id: transfer.id }, json }, keyOf(json))),
    onError: (error, json) => {
      const counted = countedProductsOf(error);
      if (counted) setAsking({ json, counted });
    },
    onSettled: () => refreshStock(client),
  });
  // One dialog at a time, and the reason comes back if they close the question.
  if (asking) {
    return (
      <CountedProductsDialog
        counted={asking.counted}
        question="¿Ya estaba en el almacén cuando lo contaron?"
        pending={cancel.isPending}
        error={countedProductsOf(cancel.error) ? null : cancel.error}
        submitLabel="Anular traslado"
        destructive
        onAnswer={(answer) => cancel.mutate({ ...asking.json, ...answer }, { onSuccess: onClose })}
        onClose={() => {
          setAsking(null);
          cancel.reset();
        }}
      />
    );
  }
  return (
    <FormDialog
      title={`Anular el traslado N.º ${transfer.number}`}
      description={`Los productos vuelven a ${describeEnd(transfer.from)}. Hazlo solo si no llegaron.`}
      pending={cancel.isPending}
      error={cancel.error}
      onClose={onClose}
      onSubmit={(data) => {
        const reason = text(data, "reason");
        setReason(reason);
        cancel.mutate({ reason }, { onSuccess: onClose });
      }}
      submitLabel="Anular traslado"
      destructive
    >
      <TextField name="reason" label="Motivo" defaultValue={reason} required maxLength={500} />
    </FormDialog>
  );
}
