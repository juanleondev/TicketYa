"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CompanionPairResponse } from "@ticketya/shared";
import { LoaderCircle, RefreshCw, Smartphone } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { QrCode } from "@/components/companion/qr-code";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiErrorMessage, parseResponse, posApi } from "@/lib/api";

const POLL_MS = 2000;

/**
 * Origin the phone opens. The register's own origin, except in local development where the
 * register runs on localhost and a real phone needs the computer's LAN address (see README).
 */
function companionOrigin(): string {
  return process.env.NEXT_PUBLIC_COMPANION_ORIGIN || window.location.origin;
}
const STATUS_KEY = ["pos", "companion"] as const;

interface PhoneVoucherDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What the photo is for, e.g. "Yape · S/ 45.00". */
  purpose: string;
  /** Called with the id of the first photo the phone sends while the dialog is open. */
  onReceived: (voucherId: string) => void;
}

/** Links a phone with a QR code if needed, then waits for the voucher photo it sends. */
export function PhoneVoucherDialog({ open, onOpenChange, purpose, onReceived }: PhoneVoucherDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg">
            <Smartphone className="size-5 text-primary" aria-hidden />
            Foto con el celular
          </DialogTitle>
          <DialogDescription>Comprobante de {purpose}</DialogDescription>
        </DialogHeader>
        {open && <PhoneVoucherFlow onReceived={onReceived} />}
      </DialogContent>
    </Dialog>
  );
}

function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function PhoneVoucherFlow({ onReceived }: { onReceived: (voucherId: string) => void }) {
  const queryClient = useQueryClient();
  const now = useNow();
  const [pairing, setPairing] = useState<CompanionPairResponse | null>(null);
  // Photos sent before the dialog opened belong to another payment.
  const [since, setSince] = useState<string | null>(null);

  const status = useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => parseResponse(posApi().api.v1.pos.companion.$get()),
    refetchInterval: (query) => (query.state.data?.status === "linked" ? false : POLL_MS),
    staleTime: 0,
    gcTime: 0,
  });
  const linked = status.data?.status === "linked";

  useEffect(() => {
    if (status.data && since === null) setSince(status.data.serverTime);
  }, [status.data, since]);

  const pair = useMutation({
    mutationFn: () => parseResponse(posApi().api.v1.pos.companion.pair.$post()),
    onSuccess: (response) => {
      setPairing(response);
      queryClient.setQueryData(STATUS_KEY, response.status);
    },
  });
  const unlink = useMutation({
    mutationFn: () => parseResponse(posApi().api.v1.pos.companion.$delete()),
    onSuccess: (response) => {
      setPairing(null);
      queryClient.setQueryData(STATUS_KEY, response);
    },
  });

  // Codes are shown only once, so a register without a linked phone always gets a fresh one.
  const needsCode = status.data !== undefined && !linked && pairing === null;
  const { mutate: startPairing, isPending: pairPending, isError: pairFailed } = pair;
  useEffect(() => {
    if (needsCode && !pairPending && !pairFailed) startPairing();
  }, [needsCode, pairPending, pairFailed, startPairing]);

  const inbox = useQuery({
    queryKey: ["pos", "voucher-inbox", since],
    queryFn: () => parseResponse(posApi().api.v1.pos.vouchers.$get({ query: { since: since ?? "" } })),
    enabled: linked && since !== null,
    refetchInterval: POLL_MS,
    staleTime: 0,
    gcTime: 0,
  });
  const received = inbox.data?.vouchers[0]?.id;
  const delivered = useRef(false);
  useEffect(() => {
    if (!received || delivered.current) return;
    delivered.current = true;
    onReceived(received);
  }, [received, onReceived]);

  const error = status.error ?? pair.error ?? unlink.error;
  if (error) {
    return (
      <div className="grid gap-3">
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(error, "No se pudo conectar con el celular.")}</AlertDescription>
        </Alert>
        <Button
          variant="outline"
          className="h-11"
          onClick={() => {
            pair.reset();
            unlink.reset();
            void status.refetch();
          }}
        >
          <RefreshCw aria-hidden />
          Reintentar
        </Button>
      </div>
    );
  }

  if (linked) {
    return (
      <div className="grid gap-4">
        <div className="flex flex-col items-center gap-3 rounded-xl bg-secondary/60 p-6 text-center">
          <span className="relative flex size-14 items-center justify-center rounded-full bg-background text-primary">
            <Smartphone className="size-7" aria-hidden />
            <LoaderCircle className="absolute -right-1 -bottom-1 size-5 animate-spin text-primary" aria-hidden />
          </span>
          <p className="font-medium">Toma la foto del comprobante con el celular vinculado.</p>
          <p className="text-muted-foreground text-sm">Aparecerá aquí apenas el celular la envíe.</p>
        </div>
        <p className="text-center text-muted-foreground text-xs">
          ¿Otro celular?{" "}
          <button
            type="button"
            className="font-medium text-primary underline-offset-2 hover:underline"
            onClick={() => unlink.mutate()}
            disabled={unlink.isPending}
          >
            Desvincular y mostrar un código nuevo
          </button>
        </p>
      </div>
    );
  }

  if (!pairing) {
    return (
      <div className="flex justify-center p-10">
        <LoaderCircle className="size-8 animate-spin text-muted-foreground" aria-label="Generando código" />
      </div>
    );
  }

  const expiresAt = pairing.status.pairCodeExpiresAt ? new Date(pairing.status.pairCodeExpiresAt).getTime() : now;
  const secondsLeft = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const origin = companionOrigin();
  const url = `${origin}/c#${pairing.code}`;

  if (secondsLeft === 0) {
    return (
      <div className="grid gap-3 text-center">
        <p className="text-muted-foreground">El código venció sin que un celular lo usara.</p>
        <Button className="h-11" onClick={() => pair.mutate()} disabled={pair.isPending}>
          <RefreshCw aria-hidden />
          Generar otro código
        </Button>
      </div>
    );
  }

  return (
    <div className="grid justify-items-center gap-3 text-center">
      <QrCode value={url} label="Código QR para vincular el celular" className="size-52 p-1" />
      <p className="text-sm">
        Escanea el código con la cámara del celular.
        <br />
        <span className="text-muted-foreground">
          O abre <span className="font-medium text-foreground">{new URL(origin).host}/c</span> y escribe:
        </span>
      </p>
      <p className="font-mono font-semibold text-2xl tracking-[0.3em]">
        {pairing.code.slice(0, 3)}-{pairing.code.slice(3)}
      </p>
      <p className="text-muted-foreground text-xs tabular-nums">
        Vence en {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, "0")}
      </p>
    </div>
  );
}
