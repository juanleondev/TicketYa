"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type AdminConnector, formatPEN, formatUSD, type SusiiPreviewResponse, toCents } from "@ticketya/shared";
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
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { adminApi, apiErrorMessage, parseResponse } from "@/lib/api";
import { Field, Spinner } from "./common";

const DEFAULT_TIMEOUT_MS = 1500;
const TIMEOUTS = [1000, 1500, 2000, 3000, 5000];

/**
 * Connects Susii, or changes its settings, in two steps: credentials, then a
 * sample of real products where the admin confirms which field is the price.
 */
export function SusiiDialog({
  connector,
  replacesErp,
  onClose,
}: {
  connector: AdminConnector | null;
  /** The ERP is the source now: saving here replaces it. */
  replacesErp: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const settings = connector?.live ?? null;
  const [businessId, setBusinessId] = useState(settings?.businessId ?? "");
  const [token, setToken] = useState("");
  const [timeoutMs, setTimeoutMs] = useState(settings?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const [sample, setSample] = useState<SusiiPreviewResponse | null>(null);
  const [priceField, setPriceField] = useState("");
  const [stockField, setStockField] = useState("");
  const [rateText, setRateText] = useState(settings?.usdRate ? String(settings.usdRate) : "");

  const rate = rateText.trim() === "" ? null : Number(rateText.trim().replace(",", "."));
  const validRate = rate === null || (rate >= 1 && rate <= 20);

  const credentials = { businessId: businessId.trim(), token: token.trim() || undefined };

  const preview = useMutation({
    mutationFn: () => parseResponse(adminApi.api.v1.admin.connectors.susii.preview.$post({ json: credentials })),
    onSuccess: (data) => {
      const known = (field: string | null | undefined) => (field && data.fields.includes(field) ? field : null);
      setSample(data);
      setPriceField(known(settings?.priceField) ?? data.suggestedPriceField ?? "");
      // "No mostrar" is kept; a field that is no longer offered goes back to the suggested one.
      const hidden = settings !== null && settings.stockField === null;
      setStockField(hidden ? "" : (known(settings?.stockField) ?? data.suggestedStockField ?? ""));
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo conectar con Susii.")),
  });

  const save = useMutation({
    mutationFn: () =>
      parseResponse(
        adminApi.api.v1.admin.connectors.susii.$put({
          json: { ...credentials, priceField, stockField: stockField || null, usdRate: rate, timeoutMs },
        }),
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "connectors"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "products"] });
      toast.success(
        connector && !replacesErp ? "Cambios guardados." : "Susii conectado. Estamos copiando tu catálogo.",
      );
      onClose();
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo guardar la conexión.")),
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{connector ? "Configurar Susii" : "Conectar Susii"}</DialogTitle>
          <DialogDescription>
            {sample
              ? "Compara estos productos con lo que ves en Susii antes de guardar."
              : "Tus cajas buscarán en una copia de tu catálogo y confirmarán precio y stock en Susii al abrir cada producto."}
          </DialogDescription>
        </DialogHeader>

        {replacesErp ? (
          <p role="alert" className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
            Ahora tu catálogo viene del ERP. Si guardas, las cajas volverán a vender los productos y precios de Susii, y
            los del ERP dejarán de aparecer.
          </p>
        ) : null}

        {sample === null ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              preview.mutate();
            }}
          >
            <Field label="Código de negocio" htmlFor="susii-business">
              <Input
                id="susii-business"
                inputMode="numeric"
                autoComplete="off"
                value={businessId}
                onChange={(event) => setBusinessId(event.target.value)}
                className="h-10"
              />
            </Field>
            <Field label={connector ? "Token (déjalo vacío para mantener el actual)" : "Token"} htmlFor="susii-token">
              <Input
                id="susii-token"
                type="password"
                autoComplete="off"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                className="h-10"
              />
            </Field>
            {connector || replacesErp ? null : (
              <p className="text-muted-foreground text-sm">
                Al conectar Susii se retira el catálogo de prueba. Tus notas de venta no cambian.
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={!/^\d+$/.test(businessId.trim()) || (!connector && !token.trim()) || preview.isPending}
              >
                {preview.isPending ? <Spinner /> : null}
                Probar conexión
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate();
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Precio de venta" htmlFor="susii-price">
                <NativeSelect
                  id="susii-price"
                  value={priceField}
                  onChange={(event) => setPriceField(event.target.value)}
                  className="h-10 w-full"
                >
                  <option value="">Elige el campo…</option>
                  {sample.fields.map((field) => (
                    <option key={field} value={field}>
                      {field}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label="Stock" htmlFor="susii-stock">
                <NativeSelect
                  id="susii-stock"
                  value={stockField}
                  onChange={(event) => setStockField(event.target.value)}
                  className="h-10 w-full"
                >
                  <option value="">No mostrar</option>
                  {sample.fields.map((field) => (
                    <option key={field} value={field}>
                      {field}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            </div>
            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Producto</TableHead>
                    <TableHead className="text-right">Precio</TableHead>
                    <TableHead className="text-right">Stock</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sample.products.map((product) => {
                    const price = product.values[priceField];
                    const cents = price === undefined ? null : toCents(price);
                    const inDollars = product.currency === "USD";
                    return (
                      <TableRow key={`${product.code}-${product.name}`}>
                        <TableCell className="whitespace-normal">
                          {product.name}
                          <span className="block text-muted-foreground text-xs">{product.code}</span>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {cents === null ? "—" : inDollars ? formatUSD(cents) : formatPEN(cents)}
                          {cents !== null && inDollars && rate !== null && validRate ? (
                            <span className="block text-muted-foreground text-xs">
                              {formatPEN(Math.round(cents * rate))}
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{product.values[stockField] ?? "—"}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            {sample.products.length === 0 ? (
              <p className="text-sm text-warning">
                Susii no tiene productos en este negocio. Crea al menos uno para elegir el precio.
              </p>
            ) : null}
            <Field label="Tipo de cambio (S/ por US$ 1)" htmlFor="susii-rate">
              <Input
                id="susii-rate"
                inputMode="decimal"
                autoComplete="off"
                placeholder="Ej. 3.75"
                value={rateText}
                onChange={(event) => setRateText(event.target.value)}
                aria-invalid={!validRate}
                aria-describedby="susii-rate-help"
                className="h-10"
              />
              <p
                id="susii-rate-help"
                className={validRate ? "text-muted-foreground text-sm" : "text-destructive text-sm"}
              >
                {validRate
                  ? "Convierte a soles los productos con precio en dólares. Si lo dejas vacío, no se venden en la caja."
                  : "Ingresa un tipo de cambio entre 1 y 20."}
              </p>
            </Field>
            <Field label="Cuánto esperar la confirmación de Susii" htmlFor="susii-timeout">
              <NativeSelect
                id="susii-timeout"
                value={String(timeoutMs)}
                onChange={(event) => setTimeoutMs(Number(event.target.value))}
                className="h-10 w-full"
              >
                {TIMEOUTS.map((value) => (
                  <option key={value} value={value}>
                    {(value / 1000).toLocaleString("es-PE")} s
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setSample(null)}>
                Atrás
              </Button>
              <Button type="submit" disabled={priceField === "" || !validRate || save.isPending}>
                {save.isPending ? <Spinner /> : null}
                {replacesErp ? "Reemplazar el ERP" : connector ? "Guardar" : "Conectar"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
