"use client";

import { formatPEN, formatUSD, lineTotal } from "@ticketya/shared";
import { ChevronDown, Minus, Plus, ShoppingCart, Trash2, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { type CartItem, cartTotals, lineGross } from "@/lib/pos/cart";
import { customerDocLabel } from "@/lib/pos/customer";
import { formatQuantity } from "@/lib/pos/money";
import { cn } from "@/lib/utils";
import { MoneyInput, QuantityInput } from "./fields";
import { usePosSession } from "./pos-context";

interface CartPanelProps {
  onCheckout: () => void;
  onEditCustomer: () => void;
}

/** Current sale: lines, discounts, customer, totals and the checkout button. */
export function CartPanel({ onCheckout, onEditCustomer }: CartPanelProps) {
  const { cart, dispatch } = usePosSession();
  const totals = cartTotals(cart);
  const [confirmClear, setConfirmClear] = useState(false);
  const discount = totals.itemsDiscount + totals.noteDiscount;

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  return (
    <section aria-labelledby="cart-title" className="flex min-h-0 flex-col rounded-xl border bg-card shadow-sm">
      <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
        <div className="flex items-center gap-2">
          <h2 id="cart-title" className="font-semibold text-lg">
            Nota de venta
          </h2>
          {cart.items.length > 0 && (
            <Badge variant="secondary" className="tabular-nums">
              {cart.items.length} {cart.items.length === 1 ? "ítem" : "ítems"}
            </Badge>
          )}
        </div>
        {cart.items.length > 0 && (
          <Button
            variant={confirmClear ? "destructive" : "ghost"}
            className="h-10"
            onClick={() => {
              if (confirmClear) dispatch({ type: "clear" });
              setConfirmClear(!confirmClear);
            }}
          >
            <Trash2 aria-hidden />
            {confirmClear ? "¿Vaciar? Toca otra vez" : "Vaciar"}
          </Button>
        )}
      </div>

      {cart.items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-muted-foreground">
          <span className="flex size-14 items-center justify-center rounded-full bg-secondary text-primary">
            <ShoppingCart className="size-7" aria-hidden />
          </span>
          <p>Agrega productos buscando o escaneando, o un ítem libre.</p>
        </div>
      ) : (
        <ul className="divide-y overflow-y-auto lg:max-h-[calc(100dvh-24rem)]">
          {cart.items.map((item) => (
            <CartLine key={item.id} item={item} />
          ))}
        </ul>
      )}

      <div className="mt-auto grid gap-3 border-t px-4 py-3">
        <button
          type="button"
          onClick={onEditCustomer}
          className="flex min-h-11 items-center gap-2 rounded-lg border border-dashed px-3 text-left text-sm hover:bg-muted"
        >
          <UserRound className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          {cart.customer ? (
            <span className="min-w-0 truncate">
              {[
                cart.customer.docNumber && `${customerDocLabel(cart.customer.docType)} ${cart.customer.docNumber}`,
                cart.customer.name,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          ) : (
            <span className="text-muted-foreground">Agregar cliente (opcional)</span>
          )}
        </button>

        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="note-discount" className="text-muted-foreground">
            Descuento a la nota (S/)
          </Label>
          <MoneyInput
            id="note-discount"
            className="h-11 w-28 text-right tabular-nums"
            value={cart.discount}
            disabled={cart.items.length === 0}
            onCommit={(value) => dispatch({ type: "setNoteDiscount", discount: value })}
          />
        </div>

        <dl className="grid grid-cols-2 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Subtotal</dt>
          <dd className="text-right tabular-nums">{formatPEN(totals.subtotal)}</dd>
          {discount > 0 && (
            <>
              <dt className="text-muted-foreground">Descuentos</dt>
              <dd className="text-right tabular-nums">-{formatPEN(discount)}</dd>
            </>
          )}
          <dt className="mt-2 border-t pt-2 font-semibold text-xl">Total</dt>
          <dd className="mt-2 border-t pt-2 text-right font-bold text-2xl text-primary tabular-nums">
            {formatPEN(totals.total)}
          </dd>
        </dl>

        <Button
          className="h-14 text-lg shadow-md shadow-primary/20"
          disabled={cart.items.length === 0}
          onClick={onCheckout}
        >
          Cobrar {formatPEN(totals.total)}
        </Button>
      </div>
    </section>
  );
}

function CartLine({ item }: { item: CartItem }) {
  const { dispatch } = usePosSession();
  const [expanded, setExpanded] = useState(false);
  const isFree = item.productId === null;

  return (
    <li className="grid gap-2 px-4 py-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium leading-snug">{item.description}</p>
          <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground text-xs">
            <span className="tabular-nums">
              {formatQuantity(item.quantity)} x {formatPEN(item.unitPrice)}
              {item.unit && !isFree ? ` / ${item.unit}` : ""}
            </span>
            {item.priceUsd != null && <span className="tabular-nums">Original {formatUSD(item.priceUsd)}</span>}
            {isFree && <Badge variant="outline">Ítem libre</Badge>}
            {item.discount > 0 && <span className="tabular-nums">Desc. -{formatPEN(item.discount)}</span>}
          </p>
        </div>
        <p className="font-semibold tabular-nums">{formatPEN(lineTotal(item))}</p>
      </div>

      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="icon-lg"
          className="size-11"
          aria-label={`Restar uno a ${item.description}`}
          disabled={item.quantity <= 1}
          onClick={() => dispatch({ type: "setQuantity", id: item.id, quantity: item.quantity - 1 })}
        >
          <Minus />
        </Button>
        <QuantityInput
          className="h-11 w-20 text-center text-base tabular-nums"
          aria-label={`Cantidad de ${item.description}`}
          value={item.quantity}
          onCommit={(quantity) => dispatch({ type: "setQuantity", id: item.id, quantity })}
        />
        <Button
          variant="outline"
          size="icon-lg"
          className="size-11"
          aria-label={`Sumar uno a ${item.description}`}
          onClick={() => dispatch({ type: "setQuantity", id: item.id, quantity: item.quantity + 1 })}
        >
          <Plus />
        </Button>
        <Button
          variant="ghost"
          className="ml-auto h-11"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {isFree ? "Precio y desc." : "Descuento"}
          <ChevronDown className={cn("transition-transform", expanded && "rotate-180")} aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon-lg"
          className="size-11 text-destructive"
          aria-label={`Quitar ${item.description}`}
          onClick={() => dispatch({ type: "remove", id: item.id })}
        >
          <Trash2 />
        </Button>
      </div>

      {expanded && (
        <div className="grid grid-cols-2 gap-3 rounded-lg bg-muted/50 p-3">
          {isFree && (
            <div className="grid gap-1.5">
              <Label htmlFor={`price-${item.id}`}>Precio unitario (S/)</Label>
              <MoneyInput
                id={`price-${item.id}`}
                className="h-11 bg-background text-right tabular-nums"
                value={item.unitPrice}
                onCommit={(unitPrice) => dispatch({ type: "setUnitPrice", id: item.id, unitPrice })}
              />
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor={`discount-${item.id}`}>Descuento (S/)</Label>
            <MoneyInput
              id={`discount-${item.id}`}
              className="h-11 bg-background text-right tabular-nums"
              value={item.discount}
              onCommit={(discount) => dispatch({ type: "setItemDiscount", id: item.id, discount })}
            />
            <p className="text-muted-foreground text-xs">Máximo {formatPEN(lineGross(item))}</p>
          </div>
        </div>
      )}
    </li>
  );
}
