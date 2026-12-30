"use client";

import { type CountedAnswer, type CountedProducts, countedProductsSchema } from "@ticketya/erp-api/schemas/fields";
import { formatLimaDateTime } from "@ticketya/shared";
import { DetailedError } from "hono/client";
import { FormDialog } from "@/components/form/fields";

/** What must be asked before saving again, if that is why the API refused. */
export function countedProductsOf(error: unknown): CountedProducts | null {
  if (!(error instanceof DetailedError) || error.statusCode !== 409) return null;
  const answer = countedProductsSchema.safeParse((error.detail as { data?: unknown } | undefined)?.data);
  return answer.success ? answer.data : null;
}

const ANSWERS = [
  { value: "yes", label: "Sí, ya estaba" },
  { value: "no", label: "No, todavía no" },
];

/**
 * Someone counted these products at about the time they came in, and only people know whether the count saw them.
 * Nothing is chosen beforehand: a wrong answer leaves the stock wrong. Give it `key={counted.countsSeen}`: if the API
 * asks again, it is about other counts.
 */
export function CountedProductsDialog({
  counted: { countedProducts, countsSeen },
  question,
  pending,
  error,
  submitLabel,
  destructive,
  onAnswer,
  onClose,
}: {
  counted: CountedProducts;
  /** Whether what moves was there when they counted, such as «¿Ya había llegado cuando lo contaron?». */
  question: string;
  pending: boolean;
  error: unknown;
  submitLabel: string;
  destructive?: boolean;
  onAnswer: (answer: CountedAnswer) => void;
  onClose: () => void;
}) {
  return (
    <FormDialog
      title={question}
      description="Se hizo un conteo por esas fechas. Con tu respuesta no se suma dos veces ni falta nada."
      pending={pending}
      error={error}
      submitLabel={submitLabel}
      destructive={destructive}
      onClose={onClose}
      onSubmit={(data) =>
        onAnswer({
          countedProductIds: countedProducts.filter(({ id }) => data.get(id) === "yes").map(({ id }) => id),
          countsSeen,
        })
      }
    >
      <ul className="divide-y">
        {countedProducts.map(({ id, code, name, countNumber, countedAt }) => (
          <li key={id} className="py-3 first:pt-0 last:pb-0">
            <fieldset disabled={pending}>
              <legend className="font-medium">{name}</legend>
              <p className="text-muted-foreground text-sm tabular-nums">
                {code} · Conteo N.º {countNumber}, {formatLimaDateTime(countedAt)}
              </p>
              <div className="mt-1 flex flex-wrap gap-x-6">
                {ANSWERS.map(({ value, label }) => (
                  <label key={value} className="flex min-h-11 items-center gap-2">
                    <input type="radio" name={id} value={value} required className="size-4 accent-primary" />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
          </li>
        ))}
      </ul>
    </FormDialog>
  );
}
