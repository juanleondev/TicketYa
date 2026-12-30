"use client";

import { Copy, Share2 } from "lucide-react";
import { useRef } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** The link of a boleta or factura, to send it to the customer: with the apps of the device when the browser can, or copied. */
export function DocumentLink({
  url,
  title,
  size = "sm",
}: {
  url: string;
  title: string;
  /** `lg` for fingers, in the register. */
  size?: "sm" | "lg";
}) {
  const field = useRef<HTMLInputElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Enlace copiado.");
    } catch {
      field.current?.select();
      toast.error("El navegador no dejó copiarlo. Cópialo desde el recuadro.");
    }
  }
  async function send() {
    try {
      await navigator.share({ title, url });
    } catch (error) {
      // Closing the list of apps without choosing one is not an error.
      if (error instanceof DOMException && error.name === "AbortError") return;
      toast.error("No se pudo enviar. Copia el enlace.");
    }
  }
  return (
    <section aria-label="Enlace para el cliente" className="grid gap-2 rounded-lg border p-3 text-sm">
      <p className="text-muted-foreground">
        Con este enlace el cliente descarga su comprobante sin tener una cuenta. Se desactiva desde el ERP.
      </p>
      <Input ref={field} readOnly value={url} aria-label="Enlace" onFocus={(event) => event.target.select()} />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size={size}
          className={size === "lg" ? "h-11 px-4" : undefined}
          onClick={() => void copy()}
        >
          <Copy aria-hidden />
          Copiar enlace
        </Button>
        {typeof navigator.share === "function" ? (
          <Button
            variant="outline"
            size={size}
            className={size === "lg" ? "h-11 px-4" : undefined}
            onClick={() => void send()}
          >
            <Share2 aria-hidden />
            Enviar
          </Button>
        ) : null}
      </div>
    </section>
  );
}
