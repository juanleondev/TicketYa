"use client";

import { formatPEN, formatUSD, type PosBootstrapResponse, type Product } from "@ticketya/shared";
import { CircleCheck, CloudOff, LoaderCircle, PackageX, Plus, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { ProductCheck } from "@/lib/pos/live-search";
import { useProductCheck } from "@/lib/pos/use-live-search";
import { cn } from "@/lib/utils";
import { BranchStockList } from "./branch-stock-list";
import { ElsewhereList } from "./elsewhere-list";

interface ProductDialogProps {
  /** Null when closed. */
  product: Product | null;
  /** Null when no system can confirm the price and stock. */
  settings: PosBootstrapResponse["liveSearch"];
  /** Whether other businesses share their catalog with this one. */
  shared: boolean;
  online: boolean;
  /** "hace 4 min", or null when the copy was never synced. */
  copyAge: string | null;
  onClose: () => void;
  onAdd: (product: Product, livePrice: boolean) => void;
}

/** A product of the results: what the copy says at once, then its price and stock in the store's system. */
export function ProductDialog({ product, onClose, ...props }: ProductDialogProps) {
  return (
    <Dialog open={product !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        {product && <ProductDetail key={product.id} product={product} {...props} />}
      </DialogContent>
    </Dialog>
  );
}

function ProductDetail({
  product: saved,
  settings,
  shared,
  online,
  copyAge,
  onAdd,
}: Omit<ProductDialogProps, "product" | "onClose"> & { product: Product }) {
  const { check, retry } = useProductCheck(saved.id, settings, online);
  const addRef = useRef<HTMLButtonElement>(null);
  const checking = settings !== null && check.status === "checking";
  const confirmed = check.status === "confirmed";
  const product = confirmed ? check.product : saved;
  const priceChanged = confirmed && product.price !== saved.price;
  const doubtful = check.status === "missing" || (confirmed && check.stock !== null && check.stock <= 0);

  // Enter adds the product as soon as there is an answer.
  useEffect(() => {
    if (!checking) addRef.current?.focus();
  }, [checking]);

  const details = [product.brand, product.category, product.sku, product.alias, product.unit].filter(Boolean);
  return (
    <>
      <DialogHeader className="pr-8">
        <DialogTitle className="text-lg leading-snug">{product.name}</DialogTitle>
        <DialogDescription>{details.length > 0 ? details.join(" · ") : "Sin más datos."}</DialogDescription>
      </DialogHeader>

      <div className="tabular-nums">
        <p className="font-semibold text-3xl text-primary">{formatPEN(product.price)}</p>
        {product.priceUsd != null && <p className="text-muted-foreground">Original {formatUSD(product.priceUsd)}</p>}
        {priceChanged && <p className="text-muted-foreground">Cambió: antes {formatPEN(saved.price)}</p>}
      </div>

      {settings && <CheckStatus check={check} source={settings.source} copyAge={copyAge} onRetry={retry} />}

      <Button
        ref={addRef}
        className="h-14 text-lg"
        variant={doubtful ? "outline" : "default"}
        disabled={checking}
        onClick={() => onAdd(product, confirmed)}
      >
        <Plus aria-hidden />
        {doubtful ? "Agregar de todos modos" : "Agregar a la nota"}
      </Button>

      {confirmed && check.otherBranches && <BranchStockList branches={check.otherBranches} />}
      {shared && <ElsewhereList productId={saved.id} online={online} />}
    </>
  );
}

function CheckStatus({
  check,
  source,
  copyAge,
  onRetry,
}: {
  check: ProductCheck;
  source: string;
  copyAge: string | null;
  onRetry: () => void;
}) {
  const copy = copyAge ? `Este precio se guardó ${copyAge}.` : "Este es el precio guardado.";
  const sourceStart = source.charAt(0).toUpperCase() + source.slice(1);
  let tone = "bg-warning/15";
  let icon: ReactNode = <TriangleAlert className="size-5 shrink-0 text-warning" aria-hidden />;
  let title: string;
  let detail: string;

  if (check.status === "checking") {
    tone = "bg-secondary";
    icon = <LoaderCircle className="size-5 shrink-0 animate-spin text-primary" aria-hidden />;
    title = `Confirmando en ${source}…`;
    detail = "Precio y stock de ahora mismo.";
  } else if (check.status === "confirmed") {
    const byBranch = check.otherBranches !== undefined;
    const now = byBranch ? `En tu sucursal, según ${source}.` : `Según ${source}, ahora mismo.`;
    if (check.stock !== null && check.stock <= 0) {
      tone = "bg-destructive/10";
      icon = <PackageX className="size-5 shrink-0 text-destructive" aria-hidden />;
      title = "Sin stock";
      detail = now;
    } else {
      tone = "bg-success/10";
      icon = <CircleCheck className="size-5 shrink-0 text-success" aria-hidden />;
      title = check.stock === null ? "Precio confirmado" : `En stock: ${check.stock.toLocaleString("es-PE")}`;
      if (check.stock !== null) detail = now;
      else if (byBranch) detail = "Esta tienda no tiene una sucursal activa en el ERP.";
      else detail = `${sourceStart} no informa el stock.`;
    }
  } else if (check.status === "missing") {
    title = `Ya no aparece en ${source}`;
    detail = copy;
  } else if (check.status === "unpriced") {
    title = `${sourceStart} no tiene su precio en soles`;
    detail = copy;
  } else if (check.status === "offline") {
    icon = <CloudOff className="size-5 shrink-0 text-warning" aria-hidden />;
    title = "Sin conexión, stock sin confirmar";
    detail = copy;
  } else {
    title = `No se pudo confirmar en ${source}`;
    detail = copy;
  }

  return (
    <div role="status" className={cn("flex min-h-16 items-center gap-3 rounded-xl px-4 py-2", tone)}>
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-base">{title}</span>
        <span className="block text-muted-foreground">{detail}</span>
      </span>
      {check.status === "failed" && (
        <Button variant="outline" className="h-11 bg-card px-4" onClick={onRetry}>
          Reintentar
        </Button>
      )}
    </div>
  );
}
