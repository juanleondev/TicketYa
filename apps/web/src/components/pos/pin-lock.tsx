"use client";

import { verifyPin } from "@ticketya/shared";
import { ArrowLeft, Delete, LoaderCircle, LogIn, UserRound } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { LocalSeller } from "@/lib/local-db";
import { useSellers } from "@/lib/pos/hooks";
import { clearPinAttempts, getPinAttempts, PIN_LOCKOUT_MS, recordPinFailure } from "@/lib/pos/pin-attempts";
import { cn } from "@/lib/utils";
import { usePosSession } from "./pos-context";
import { useSaleDocuments } from "./sale-documents";

const MAX_PIN_LENGTH = 6;
const MIN_PIN_LENGTH = 4;
const LOCKOUT_SECONDS = PIN_LOCKOUT_MS / 1000;

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}

/** Seller selection and PIN keypad. PINs are checked offline against the synced hashes. */
export function PinLock() {
  const sellers = useSellers();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = sellers?.find((seller) => seller.id === selectedId) ?? (sellers?.length === 1 ? sellers[0] : null);

  if (sellers === undefined) {
    return (
      <main className="flex flex-1 items-center justify-center">
        <LoaderCircle className="size-8 animate-spin text-muted-foreground" aria-label="Cargando" />
      </main>
    );
  }

  if (sellers.length === 0) {
    return (
      <main className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <UserRound className="size-12 text-muted-foreground" aria-hidden />
        <h1 className="font-semibold text-2xl">No hay vendedores con PIN</h1>
        <p className="max-w-md text-muted-foreground">
          Un administrador debe asignar un PIN a cada vendedor en la sección Equipo del panel de administración. La caja
          lo recibirá en la próxima sincronización.
        </p>
      </main>
    );
  }

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-6 p-4">
      {selected ? (
        <PinPad
          key={selected.id}
          seller={selected}
          onBack={sellers.length > 1 ? () => setSelectedId(null) : undefined}
        />
      ) : (
        <section className="w-full max-w-3xl space-y-4" aria-labelledby="seller-title">
          <h1 id="seller-title" className="text-center font-semibold text-2xl">
            ¿Quién vende?
          </h1>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {sellers.map((seller) => (
              <li key={seller.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(seller.id)}
                  className="flex min-h-28 w-full flex-col items-center justify-center gap-2 rounded-xl border bg-card p-4 font-medium text-lg shadow-xs transition-colors hover:border-primary/40 hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:translate-y-px"
                >
                  <span
                    className="flex size-12 items-center justify-center rounded-full bg-secondary font-semibold text-base text-primary"
                    aria-hidden
                  >
                    {initials(seller.name)}
                  </span>
                  <span className="line-clamp-2 text-center">{seller.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

function PinPad({ seller, onBack }: { seller: LocalSeller; onBack?: () => void }) {
  const { unlock } = usePosSession();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { setBusy } = useSaleDocuments();
  useEffect(() => {
    setBusy(pin !== "");
    return () => setBusy(false);
  }, [pin, setBusy]);
  const [checking, setChecking] = useState(false);
  // Attempts are stored per seller outside this component, so remounting it does not reset the lockout.
  const [lockedUntil, setLockedUntil] = useState<number | null>(() => getPinAttempts(seller.id).lockedUntil);
  const [now, setNow] = useState(() => Date.now());

  const secondsLeft = lockedUntil ? Math.max(0, Math.ceil((lockedUntil - now) / 1000)) : 0;
  const locked = secondsLeft > 0;

  useEffect(() => {
    if (!lockedUntil) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [lockedUntil]);

  const submit = useCallback(async () => {
    if (checking || locked || pin.length < MIN_PIN_LENGTH) return;
    setChecking(true);
    const ok = await verifyPin(pin, seller.pinHash);
    setChecking(false);
    if (ok) {
      clearPinAttempts(seller.id);
      unlock(seller);
      return;
    }
    setPin("");
    const attempts = recordPinFailure(seller.id);
    if (attempts.lockedUntil) {
      setLockedUntil(attempts.lockedUntil);
      setNow(Date.now());
      setError(`Demasiados intentos. Espera ${LOCKOUT_SECONDS} segundos.`);
    } else {
      setError("PIN incorrecto. Inténtalo de nuevo.");
    }
  }, [checking, locked, pin, seller, unlock]);

  const press = useCallback(
    (digit: string) => {
      if (locked || checking) return;
      setError(null);
      setPin((current) => (current.length < MAX_PIN_LENGTH ? current + digit : current));
    },
    [locked, checking],
  );

  const backspace = useCallback(() => setPin((current) => current.slice(0, -1)), []);

  // Physical keyboards and numeric pads work too.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (/^\d$/.test(event.key)) press(event.key);
      else if (event.key === "Backspace") backspace();
      else if (event.key === "Enter") void submit();
      else if (event.key === "Escape") onBack?.();
      else return;
      event.preventDefault();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [press, backspace, submit, onBack]);

  const keyClass = "h-16 text-2xl font-semibold rounded-xl sm:h-18";

  return (
    <section className="flex w-full max-w-xs flex-col items-center gap-5" aria-labelledby="pin-title">
      <div className="space-y-1 text-center">
        <p className="text-muted-foreground text-sm">Ingresa tu PIN</p>
        <h1 id="pin-title" className="font-semibold text-2xl">
          {seller.name}
        </h1>
      </div>

      <div className="flex gap-3" role="img" aria-label={`${pin.length} dígitos ingresados`}>
        {Array.from({ length: MAX_PIN_LENGTH }, (_, i) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length list of PIN slots.
            key={i}
            className={cn(
              "size-4 rounded-full border-2 border-primary/40 transition-colors",
              i < pin.length && "border-primary bg-primary",
              i >= MIN_PIN_LENGTH && i >= pin.length && "border-dashed",
            )}
          />
        ))}
      </div>

      <p className="min-h-5 text-center text-destructive text-sm" role="alert">
        {locked ? `Demasiados intentos. Espera ${secondsLeft} s.` : error}
      </p>

      <div className="grid w-full grid-cols-3 gap-3">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((digit) => (
          <Button key={digit} variant="outline" className={keyClass} onClick={() => press(digit)} disabled={locked}>
            {digit}
          </Button>
        ))}
        <Button variant="ghost" className={keyClass} onClick={backspace} disabled={locked} aria-label="Borrar">
          <Delete className="size-7" />
        </Button>
        <Button variant="outline" className={keyClass} onClick={() => press("0")} disabled={locked}>
          0
        </Button>
        <Button
          className={keyClass}
          onClick={() => void submit()}
          disabled={locked || checking || pin.length < MIN_PIN_LENGTH}
          aria-label="Ingresar"
        >
          {checking ? <LoaderCircle className="size-7 animate-spin" /> : <LogIn className="size-7" />}
        </Button>
      </div>

      {onBack && (
        <Button variant="ghost" className="h-12 text-base" onClick={onBack}>
          <ArrowLeft aria-hidden />
          Elegir otro vendedor
        </Button>
      )}
    </section>
  );
}
