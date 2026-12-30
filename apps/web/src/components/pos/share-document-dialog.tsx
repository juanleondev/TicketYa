"use client";

import { useMutation } from "@tanstack/react-query";
import { Link } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DocumentLink } from "@/components/document-link";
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
import type { LocalSaleNote } from "@/lib/local-db";
import { documentLabel } from "@/lib/pos/document";
import { askDocumentLink, type LinkAnswer, sendNoteFirst } from "@/lib/pos/document-print";
import { usePosSession } from "./pos-context";
import { useSaleDocuments } from "./sale-documents";

const WHY_NOT = {
  pending: "Todavía no está lista. Inténtalo en un momento.",
  offline: "Para crear el enlace necesitas conexión.",
  unavailable: "El ERP no respondió. Inténtalo en un momento.",
};

const whyNot = (answer: Exclude<LinkAnswer, { status: "ready" }>) =>
  answer.status === "refused" ? answer.reason : WHY_NOT[answer.status];

export interface SharedDocument {
  note: LocalSaleNote;
  /** What the ERP issued, or what was asked for until there is news of it. */
  type: NonNullable<LocalSaleNote["requestedDocument"]>;
  /** Series and number. */
  number: string | null;
}

/** Gives the customer a link to the boleta or factura of a sale of the history. It comes from the ERP. */
export function ShareDocumentDialog({
  shared: { note, type, number },
  onClose,
}: {
  shared: SharedDocument;
  onClose: () => void;
}) {
  const device = useDeviceRegistration();
  const { seller } = usePosSession();
  const { close: closeInSale } = useSaleDocuments();
  /** The ERP may be saving that it was given: closed now, nobody would see the link. */
  const [isGiving, setIsGiving] = useState(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const share = useMutation({
    mutationFn: async (sellerId: string): Promise<LinkAnswer> => {
      if (note.syncStatus === "pending") await sendNoteFirst(note.id);
      // Closed meanwhile: nobody would see the link.
      if (!here.current) return { status: "unavailable" };
      setIsGiving(true);
      const answer = await askDocumentLink(note.id, sellerId);
      setIsGiving(false);
      // They have it, so Vender does not offer to print it any more.
      if (answer.status === "ready") closeInSale(note.id);
      return answer;
    },
    // Offline it says so now, instead of giving the document later.
    networkMode: "always",
  });

  const title = number ? `${documentLabel(type)} ${number}` : documentLabel(type);
  const answer = share.data;
  const blocked =
    device && device.registerId !== note.registerId
      ? "Es de otra caja. Para enviarla, un administrador debe activar esa caja en este equipo."
      : seller
        ? null
        : "Para enviarla, ingresa tu PIN en Vender.";
  const problem =
    blocked ??
    (share.isError ? "No se pudo crear el enlace." : answer && answer.status !== "ready" ? whyNot(answer) : null);

  const close = () => {
    if (!isGiving) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Al crear su enlace cuenta como entregada al cliente, y ya no se podrá anular.
          </DialogDescription>
        </DialogHeader>
        {problem && !share.isPending && answer?.status !== "ready" ? (
          <p role="status" className="rounded-lg bg-muted p-3 text-sm">
            {problem}
          </p>
        ) : null}
        {answer?.status === "ready" ? <DocumentLink url={answer.url} title={title} size="lg" /> : null}
        <DialogFooter>
          <Button variant="outline" className="h-11 px-4" onClick={close} disabled={isGiving}>
            Cerrar
          </Button>
          {answer?.status === "ready" ? null : (
            <Button
              className="h-11 px-4"
              onClick={() => seller && share.mutate(seller.id)}
              disabled={blocked !== null || share.isPending || answer?.status === "refused"}
            >
              <Link aria-hidden />
              {share.isPending ? "Creando…" : "Crear enlace"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
