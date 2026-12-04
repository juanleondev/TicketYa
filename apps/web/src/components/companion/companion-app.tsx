"use client";

import { newId } from "@ticketya/shared";
import { Camera, CheckCircle2, LoaderCircle, RotateCcw, Send, Smartphone } from "lucide-react";
import { type ChangeEvent, type FormEvent, useCallback, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Logo } from "@/components/brand/logo";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiErrorMessage, apiErrorStatus, createCompanionApi, parseResponse } from "@/lib/api";
import {
  type CompanionLink,
  clearCompanionLink,
  loadCompanionLink,
  pairCodeFromHash,
  saveCompanionLink,
} from "@/lib/companion";
import { compressPhoto, photoFile } from "@/lib/image";
import { cn } from "@/lib/utils";

const UNLINKED_MESSAGE = "Este celular ya no está vinculado. Vuelve a vincularlo desde la caja.";

const timeFormat = new Intl.DateTimeFormat("es-PE", { hour: "numeric", minute: "2-digit", timeZone: "America/Lima" });

/** `/c`: the seller's phone as a camera for payment vouchers of the register it is linked to. */
export function CompanionApp() {
  // undefined until the stored link is read on the client.
  const [link, setLink] = useState<CompanionLink | null | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);

  const claim = useCallback(async (code: string) => {
    setClaiming(true);
    setNotice(null);
    try {
      const claimed = await parseResponse(createCompanionApi("").api.v1.companion.claim.$post({ json: { code } }));
      saveCompanionLink(claimed);
      setLink(claimed);
      toast.success(`Vinculado con ${claimed.registerName}`);
    } catch (error) {
      setNotice(apiErrorMessage(error, "No se pudo vincular el celular."));
    } finally {
      setClaiming(false);
    }
  }, []);

  useEffect(() => {
    // Also on `hashchange`: scanning the QR with this page already open only changes the hash.
    function claimFromHash(): boolean {
      const code = pairCodeFromHash(window.location.hash);
      if (!code) return false;
      // The code works once: drop it from the address so a reload does not reuse it.
      window.history.replaceState(null, "", window.location.pathname);
      setLink(null);
      void claim(code);
      return true;
    }
    if (!claimFromHash()) setLink(loadCompanionLink());
    const onHashChange = () => void claimFromHash();
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [claim]);

  const unlinked = useCallback((message: string | null) => {
    clearCompanionLink();
    setLink(null);
    setNotice(message);
  }, []);

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col gap-6 p-4 pb-8">
      <header className="flex items-center justify-between pt-2">
        <Logo />
        <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary px-2.5 py-1 font-medium text-secondary-foreground text-xs">
          <Smartphone className="size-3.5" aria-hidden />
          Celular vinculado
        </span>
      </header>
      {link === undefined ? (
        <LoaderCircle className="mx-auto mt-16 size-8 animate-spin text-muted-foreground" aria-label="Cargando" />
      ) : link ? (
        <LinkedView link={link} onUnlinked={unlinked} />
      ) : (
        <PairView notice={notice} claiming={claiming} onClaim={claim} />
      )}
    </main>
  );
}

function PairView({
  notice,
  claiming,
  onClaim,
}: {
  notice: string | null;
  claiming: boolean;
  onClaim: (code: string) => void;
}) {
  const [code, setCode] = useState("");

  function submit(event: FormEvent) {
    event.preventDefault();
    if (code.trim() !== "") onClaim(code);
  }

  return (
    <section className="flex flex-col gap-5" aria-labelledby="pair-title">
      <div className="grid gap-2">
        <h1 id="pair-title" className="font-semibold text-2xl tracking-tight">
          Vincula este celular con la caja
        </h1>
        <p className="text-muted-foreground">
          En la caja, al cobrar con Yape, Plin o transferencia, toca <strong>Usar celular</strong> y escanea el código
          QR con la cámara de este celular.
        </p>
      </div>
      {notice && (
        <Alert variant="destructive">
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}
      {claiming ? (
        <p className="flex items-center gap-2 text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" aria-hidden />
          Vinculando…
        </p>
      ) : (
        <form onSubmit={submit} className="grid gap-2 rounded-xl border bg-card p-4">
          <Label htmlFor="pair-code">¿No puedes escanear? Escribe el código de la caja</Label>
          <div className="flex gap-2">
            <Input
              id="pair-code"
              className="h-12 font-mono text-lg uppercase tracking-[0.2em]"
              autoComplete="off"
              autoCapitalize="characters"
              maxLength={7}
              placeholder="ABC-123"
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
            <Button type="submit" className="h-12 px-5">
              Vincular
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

interface SentPhoto {
  id: string;
  url: string;
  sentAt: Date;
}

function LinkedView({ link, onUnlinked }: { link: CompanionLink; onUnlinked: (message: string | null) => void }) {
  const inputId = useId();
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [busy, setBusy] = useState<"processing" | "sending" | null>(null);
  const [sent, setSent] = useState<SentPhoto[]>([]);
  const api = createCompanionApi(link.token);

  // Confirms the link is still valid (the register may have unlinked this phone).
  useEffect(() => {
    void createCompanionApi(link.token)
      .api.v1.companion.me.$get()
      .then((response) => {
        if (response.status === 401) onUnlinked(UNLINKED_MESSAGE);
      })
      .catch(() => {
        // Offline: the upload will tell.
      });
  }, [link.token, onUnlinked]);

  async function onPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy("processing");
    try {
      const blob = await compressPhoto(file);
      setPhoto((current) => {
        if (current) URL.revokeObjectURL(current.url);
        return { blob, url: URL.createObjectURL(blob) };
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo leer la foto.");
    } finally {
      setBusy(null);
    }
  }

  async function send() {
    if (!photo) return;
    setBusy("sending");
    const id = newId();
    try {
      await parseResponse(
        api.api.v1.companion.vouchers[":id"].$put({ param: { id }, form: { file: photoFile(photo.blob, id) } }),
      );
      setSent((current) => [{ id, url: photo.url, sentAt: new Date() }, ...current].slice(0, 6));
      setPhoto(null);
      toast.success(`Foto enviada a ${link.registerName}`);
    } catch (error) {
      if (apiErrorStatus(error) === 401) onUnlinked(UNLINKED_MESSAGE);
      else toast.error(apiErrorMessage(error, "No se pudo enviar la foto. Revisa la conexión e inténtalo de nuevo."));
    } finally {
      setBusy(null);
    }
  }

  async function unlink() {
    try {
      await api.api.v1.companion.me.$delete();
    } catch {
      // Offline: the token still expires on its own.
    }
    onUnlinked(null);
  }

  const cameraLabel = (
    <label
      htmlFor={inputId}
      className={cn(
        buttonVariants({ variant: photo ? "outline" : "default" }),
        "h-14 cursor-pointer text-base",
        busy && "pointer-events-none opacity-50",
      )}
    >
      {busy === "processing" ? (
        <LoaderCircle className="size-5 animate-spin" aria-hidden />
      ) : photo ? (
        <RotateCcw className="size-5" aria-hidden />
      ) : (
        <Camera className="size-5" aria-hidden />
      )}
      {photo ? "Tomar otra" : "Tomar foto del comprobante"}
    </label>
  );

  return (
    <section className="flex flex-1 flex-col gap-5" aria-labelledby="linked-title">
      <div className="grid gap-1 rounded-xl border bg-card p-4">
        <p className="text-muted-foreground text-sm">{link.businessName}</p>
        <h1 id="linked-title" className="font-semibold text-xl">
          {link.registerName} · {link.storeName}
        </h1>
        <p className="text-muted-foreground text-xs">
          Vinculado hasta las {timeFormat.format(new Date(link.expiresAt))}
        </p>
      </div>

      {photo ? (
        <div className="grid gap-3">
          {/* biome-ignore lint/performance/noImgElement: local object URL of the photo just taken. */}
          <img
            src={photo.url}
            alt="Foto del comprobante"
            className="max-h-[50dvh] w-full rounded-xl border object-contain"
          />
          <Button className="h-14 text-base" onClick={send} disabled={busy !== null}>
            {busy === "sending" ? <LoaderCircle className="size-5 animate-spin" aria-hidden /> : <Send aria-hidden />}
            Enviar a {link.registerName}
          </Button>
          {cameraLabel}
        </div>
      ) : (
        <div className="grid gap-3">
          <p className="text-muted-foreground">
            Pide al cliente que muestre la pantalla de su pago y toma la foto. Llegará a la caja que está cobrando.
          </p>
          {cameraLabel}
        </div>
      )}
      <input
        id={inputId}
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        onChange={onPhoto}
        disabled={busy !== null}
      />

      {sent.length > 0 && (
        <div className="grid gap-2">
          <h2 className="font-medium text-sm">Enviadas</h2>
          <ul className="grid grid-cols-3 gap-2">
            {sent.map((item) => (
              <li key={item.id} className="relative overflow-hidden rounded-lg border">
                {/* biome-ignore lint/performance/noImgElement: local object URL of a photo already sent. */}
                <img src={item.url} alt="" className="aspect-[3/4] w-full object-cover" />
                <span className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-background/85 px-1.5 py-0.5 text-xs">
                  <CheckCircle2 className="size-3 text-success" aria-hidden />
                  {timeFormat.format(item.sentAt)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <button
        type="button"
        onClick={unlink}
        className="mt-auto self-center text-muted-foreground text-sm underline-offset-2 hover:underline"
      >
        Desvincular este celular
      </button>
    </section>
  );
}
