"use client";

import { Camera, LoaderCircle, Smartphone, X } from "lucide-react";
import { type ChangeEvent, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { posApi } from "@/lib/api";
import { compressPhoto } from "@/lib/image";
import { localDb } from "@/lib/local-db";
import { useOnline } from "@/lib/pos/hooks";
import { saveLocalVoucher } from "@/lib/pos/vouchers";
import { cn } from "@/lib/utils";
import { PhoneVoucherDialog } from "./phone-voucher-dialog";

/** Object URL of a voucher photo: from this register's storage, or from the API when the phone sent it. */
function useVoucherPreview(voucherId: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!voucherId) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    void (async () => {
      const local = await localDb.vouchers.get(voucherId);
      let blob = local?.blob;
      if (!blob) {
        const response = await posApi().api.v1.pos.vouchers[":id"].file.$get({ param: { id: voucherId } });
        if (!response.ok) return;
        blob = await response.blob();
      }
      if (cancelled) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    })().catch((error) => console.warn("Voucher preview failed", error));
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [voucherId]);
  return url;
}

interface VoucherFieldProps {
  value: string | null;
  onChange: (voucherId: string | null) => void;
  /** Called with photos taken on this register, so they can be discarded if the sale is cancelled. */
  onLocalPhoto: (voucherId: string) => void;
  /** What the photo is for, e.g. "Yape · S/ 45.00". */
  purpose: string;
}

/** Optional photo of the payment proof: taken with this device's camera or sent from the linked phone. */
export function VoucherField({ value, onChange, onLocalPhoto, purpose }: VoucherFieldProps) {
  const inputId = useId();
  const online = useOnline();
  const preview = useVoucherPreview(value);
  const [processing, setProcessing] = useState(false);
  const [phoneOpen, setPhoneOpen] = useState(false);

  async function onPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setProcessing(true);
    try {
      const id = await saveLocalVoucher(await compressPhoto(file));
      onLocalPhoto(id);
      onChange(id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo guardar la foto.");
    } finally {
      setProcessing(false);
    }
  }

  if (value) {
    return (
      <div className="flex items-center gap-3 rounded-lg bg-muted/60 p-2">
        <a
          href={preview ?? undefined}
          target="_blank"
          rel="noreferrer"
          className="block size-16 shrink-0 overflow-hidden rounded-md border bg-background"
          aria-label="Ver la foto del comprobante"
        >
          {preview ? (
            // biome-ignore lint/performance/noImgElement: local object URL, nothing for next/image to optimize.
            <img src={preview} alt="" className="size-full object-cover" />
          ) : (
            <LoaderCircle className="m-auto mt-5 size-5 animate-spin text-muted-foreground" aria-hidden />
          )}
        </a>
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-medium">Comprobante adjunto</p>
          <p className="text-muted-foreground text-xs">Se guarda con la nota de venta.</p>
        </div>
        <Button type="button" variant="ghost" size="icon-lg" onClick={() => onChange(null)} aria-label="Quitar foto">
          <X />
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-1.5">
      <span className="font-medium text-sm">Foto del comprobante (opcional)</span>
      <div className="grid grid-cols-2 gap-2">
        <label
          htmlFor={inputId}
          className={cn(
            buttonVariants({ variant: "outline" }),
            "h-11 cursor-pointer",
            processing && "pointer-events-none opacity-50",
          )}
        >
          {processing ? <LoaderCircle className="animate-spin" aria-hidden /> : <Camera aria-hidden />}
          Tomar foto aquí
        </label>
        <input
          id={inputId}
          type="file"
          accept="image/*"
          capture="environment"
          className="sr-only"
          onChange={onPhoto}
          disabled={processing}
        />
        <Button
          type="button"
          variant="outline"
          className="h-11"
          onClick={() => setPhoneOpen(true)}
          disabled={!online}
          title={online ? undefined : "Necesita conexión a internet"}
        >
          <Smartphone aria-hidden />
          Usar celular
        </Button>
      </div>
      <PhoneVoucherDialog
        open={phoneOpen}
        onOpenChange={setPhoneOpen}
        purpose={purpose}
        onReceived={(voucherId) => {
          onChange(voucherId);
          setPhoneOpen(false);
          toast.success("Foto recibida del celular");
        }}
      />
    </div>
  );
}
