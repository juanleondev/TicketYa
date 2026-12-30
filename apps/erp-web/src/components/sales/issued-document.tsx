"use client";

import type { IssueSalesDocumentResponse } from "@ticketya/erp-api/schemas/sales-documents";
import { CircleCheckIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { formatMoney, formatQuantity } from "@/lib/amounts";
import { formatDate } from "@/lib/dates";
import { DOC_TYPES } from "@/lib/parties";
import { DOCUMENT_TYPES } from "@/lib/sales-document";

/** What this screen issues: the answer could also be a credit note. */
const TYPES: Partial<Record<string, string>> = DOCUMENT_TYPES;

/** What was issued, and what the user must know about it. */
export function IssuedDocument({
  answer: { document, shortages, notice },
  branchName,
  onSeen,
  onAnother,
}: {
  answer: IssueSalesDocumentResponse;
  branchName: string;
  onSeen: () => void;
  onAnother: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // The form is gone, and with it the focus.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it appears.
  useEffect(() => {
    heading.current?.focus();
    onSeen();
  }, []);
  const { customer, payment } = document;
  const nameOf = (productId: string) =>
    document.lines.find((line) => line.productId === productId)?.description ?? "Un producto";
  return (
    <section aria-label="Comprobante emitido" className="max-w-xl rounded-xl border bg-card p-6 shadow-sm">
      <CircleCheckIcon className="size-10 text-success" aria-hidden />
      <h2 ref={heading} tabIndex={-1} className="mt-3 font-semibold text-xl outline-none">
        {TYPES[document.type]}{" "}
        <span className="tabular-nums">
          {document.series}-{document.number}
        </span>{" "}
        emitida
      </h2>
      <p className="mt-1 text-muted-foreground text-sm">Queda pendiente de enviarse a SUNAT.</p>
      <p className="mt-4 font-semibold text-3xl text-primary tabular-nums">
        {formatMoney(document.total, document.currency)}
      </p>
      <p className="mt-1 text-sm">
        {customer ? `${customer.name} · ${DOC_TYPES[customer.docType]} ${customer.docNumber}` : "Sin datos del cliente"}
      </p>
      {payment ? (
        <p className="text-sm">
          {payment.condition === "cash" ? "Pagada al contado" : `Al crédito, vence el ${formatDate(payment.dueDate)}`}
        </p>
      ) : null}
      <p className="text-muted-foreground text-sm">Emitida en {branchName}</p>
      {shortages.length > 0 || notice || document.needsReview ? (
        <ul className="mt-4 grid gap-1 rounded-lg bg-warning/15 px-3 py-2 text-sm text-warning">
          {shortages.map(({ productId, warehouseId, balance }) => (
            <li key={`${productId} ${warehouseId}`}>
              {nameOf(productId)}: el stock quedó en {formatQuantity(balance)}.
            </li>
          ))}
          {notice ? <li>{notice}</li> : null}
          {document.needsReview ? <li>Tiene líneas sin producto: revisa el stock de lo que entregaste.</li> : null}
        </ul>
      ) : null}
      <div className="mt-6 flex flex-wrap gap-2">
        <Button size="lg" className="h-11" onClick={onAnother}>
          Emitir otro
        </Button>
        <Link
          href={`/sales/${document.id}`}
          className={buttonVariants({ variant: "outline", size: "lg", className: "h-11" })}
        >
          Ver comprobante
        </Link>
      </div>
    </section>
  );
}
