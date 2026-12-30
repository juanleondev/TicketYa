"use client";

import { RotateCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useDeviceRegistration } from "@/lib/device";
import type { LocalCashMovement, LocalSaleNote } from "@/lib/local-db";
import { type ResendType, resendRejected } from "@/lib/pos/resend";
import { runSync } from "@/lib/pos/sync-engine";
import { usePosSession } from "./pos-context";

const TEXTS: Record<ResendType, { title: string; check: string; otherRegister: string }> = {
  "sale_note.push": {
    title: "Volver a enviar esta nota",
    check:
      "Antes pide a un administrador que revise en el panel que nadie la haya registrado de nuevo. Si ya está, la venta se contaría dos veces.",
    otherRegister: "Es de otra caja. Para volver a enviarla, un administrador debe activar esa caja en este equipo.",
  },
  "cash_movement.push": {
    title: "Volver a enviar este movimiento",
    check:
      "Antes pide a un administrador que revise en el panel que nadie lo haya registrado de nuevo. Si ya está, el dinero se contaría dos veces.",
    otherRegister: "Es de otra caja. Para volver a enviarlo, un administrador debe activar esa caja en este equipo.",
  },
};

/** On what the server refused: a seller of its register decides to send it again, or it says what is missing. */
export function ResendButton({
  type,
  record,
  summary,
}: {
  type: ResendType;
  record: Pick<LocalSaleNote | LocalCashMovement, "id" | "registerId" | "syncStatus">;
  /** Which one it is, for the confirmation: number or reason, and amount. */
  summary: string;
}) {
  const device = useDeviceRegistration();
  const { seller } = usePosSession();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  if (record.syncStatus !== "rejected" || !device) return null;
  const { title, check, otherRegister } = TEXTS[type];
  if (record.registerId !== device.registerId || !seller) {
    return (
      <p className="max-w-64 text-muted-foreground text-sm">
        {record.registerId !== device.registerId ? otherRegister : "Para volver a enviar, ingresa tu PIN en Vender."}
      </p>
    );
  }

  async function resend() {
    setSaving(true);
    try {
      const result = await resendRejected(type, record.id);
      if (result === "queued") {
        toast.success("Listo, se enviará de nuevo.");
        void runSync();
      } else if (result === "loan_first") {
        toast.error("Primero vuelve a enviar el préstamo que se está devolviendo.");
      }
      setOpen(false);
    } catch (error) {
      console.error(error);
      toast.error("No se pudo preparar el envío. Inténtalo de nuevo.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Button variant="outline" className="h-11 px-4" onClick={() => setOpen(true)}>
        <RotateCw aria-hidden />
        Volver a enviar
      </Button>
      <Dialog open={open} onOpenChange={(next) => (saving ? undefined : setOpen(next))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{summary}</DialogDescription>
          </DialogHeader>
          <p className="rounded-lg bg-warning/15 p-3 text-sm text-warning">{check}</p>
          <DialogFooter>
            <Button variant="outline" className="h-11 px-4" disabled={saving} onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button className="h-11 px-4" disabled={saving} onClick={() => void resend()}>
              Ya revisé, volver a enviar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
