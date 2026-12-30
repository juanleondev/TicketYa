"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Purchase, SupplierCreditNote, VoidPurchaseResponse } from "@ticketya/erp-api/schemas/purchases";
import { useState } from "react";
import { Notice } from "@/components/common";
import { FormDialog, TextField } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { InputError, parseResponse } from "@/lib/api";
import { useSaveKey } from "@/lib/save-key";
import { formatQuantity } from "@/lib/stock";

const shortagesKey = (id: string) => ["purchase-shortages", id];

/** What every change of a registered purchase does with the data of the screens. */
export function useAfterPurchaseChange(id: string) {
  const client = useQueryClient();
  return {
    /** Stock, costs and debts of any screen load again when they are opened. */
    forget: () => {
      client.removeQueries({ queryKey: ["list"], type: "inactive" });
      client.invalidateQueries({ refetchType: "none" });
    },
    show: ({ purchase, shortages }: VoidPurchaseResponse) => {
      client.setQueryData(["purchase", id], purchase);
      client.setQueryData(shortagesKey(id), shortages);
    },
    reload: () => client.invalidateQueries({ queryKey: ["purchase", id] }),
  };
}

/** What was already sold when it was taken out of the stock by the last change. */
export function Shortages({ purchase }: { purchase: Purchase }) {
  const { data = [] } = useQuery<VoidPurchaseResponse["shortages"]>({
    queryKey: shortagesKey(purchase.id),
    queryFn: () => [],
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (data.length === 0) return null;
  return (
    <Notice title="Quedó stock en negativo">
      <ul>
        {data.map(({ productId, warehouseId, balance }) => (
          <li key={`${productId} ${warehouseId}`}>
            {purchase.lines.find((line) => line.productId === productId)?.productName}: {formatQuantity(balance)}
          </li>
        ))}
      </ul>
    </Notice>
  );
}

/** Voids the purchase, or one of its credit notes. Mount it to open it. */
function VoidDialog({
  purchase,
  note,
  onClose,
}: {
  purchase: Purchase;
  note?: SupplierCreditNote;
  onClose: () => void;
}) {
  const { api } = useWorkspace();
  const changes = useAfterPurchaseChange(purchase.id);
  const keyOf = useSaveKey();
  const run = useMutation({
    mutationFn: async (reason: string) => {
      if (reason.length < 3) throw new InputError("Escribe el motivo, con 3 letras o más.");
      const json = { reason };
      const { id } = purchase;
      return note
        ? parseResponse(
            api.purchases[":id"]["credit-notes"][":noteId"].void.$post(
              { param: { id, noteId: note.id }, json },
              keyOf(json),
            ),
          )
        : parseResponse(api.purchases[":id"].void.$post({ param: { id }, json }, keyOf(json)));
    },
    onSettled: changes.forget,
    onSuccess: changes.show,
  });
  return (
    <FormDialog
      title={note ? "¿Anular la nota de crédito?" : "¿Anular la compra?"}
      description={
        note
          ? "Los productos vuelven al stock y la deuda vuelve a subir. La nota queda en el historial."
          : "Sale del stock lo que ingresó y se cierra la deuda. La compra queda en el historial."
      }
      submitLabel="Anular"
      destructive
      pending={run.isPending}
      error={run.error}
      onClose={() => {
        // It may be void, with only the answer lost.
        if (run.isError) changes.reload();
        onClose();
      }}
      onSubmit={(data) => run.mutate(String(data.get("reason")).trim(), { onSuccess: onClose })}
    >
      <TextField name="reason" label="Motivo" maxLength={300} required />
    </FormDialog>
  );
}

function DeleteDraftDialog({ purchase, onClose }: { purchase: Purchase; onClose: () => void }) {
  const { api } = useWorkspace();
  const changes = useAfterPurchaseChange(purchase.id);
  const [key] = useState(() => crypto.randomUUID());
  const run = useMutation({
    mutationFn: () =>
      parseResponse(
        api.purchases[":id"].$delete({ param: { id: purchase.id } }, { headers: { "Idempotency-Key": key } }),
      ),
    onSettled: changes.forget,
    onSuccess: changes.reload,
  });
  return (
    <FormDialog
      title="¿Eliminar el borrador?"
      description="Dejará de aparecer en tus compras. Sus datos se conservan en el historial."
      submitLabel="Eliminar"
      destructive
      pending={run.isPending}
      error={run.error}
      onClose={() => {
        if (run.isError) changes.reload();
        onClose();
      }}
      onSubmit={() => run.mutate(undefined, { onSuccess: onClose })}
    />
  );
}

/** A button that opens the question. */
export function ChangeButton({
  purchase,
  note,
  label,
}: {
  purchase: Purchase;
  note?: SupplierCreditNote;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Button variant={note ? "ghost" : "outline"} size="lg" className="h-11 lg:h-9" onClick={() => setOpen(true)}>
        {label}
      </Button>
      {!open ? null : purchase.status === "draft" ? (
        <DeleteDraftDialog purchase={purchase} onClose={close} />
      ) : (
        <VoidDialog purchase={purchase} note={note} onClose={close} />
      )}
    </>
  );
}
