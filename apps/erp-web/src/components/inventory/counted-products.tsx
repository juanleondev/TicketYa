"use client";

import { type CountedAnswer, type CountedProducts, countedProductsSchema } from "@ticketya/erp-api/schemas/fields";
import { formatLimaDateTime } from "@ticketya/shared";
import { DetailedError } from "hono/client";
import { type RefObject, useEffect, useState } from "react";
import { FormDialog } from "@/components/form/fields";

/** What must be asked before saving again, if that is why the API refused. */
export function countedProductsOf(error: unknown): CountedProducts | null {
  if (!(error instanceof DetailedError) || error.statusCode !== 409) return null;
  const answer = countedProductsSchema.safeParse((error.detail as { data?: unknown } | undefined)?.data);
  return answer.success ? answer.data : null;
}

/**
 * Saving locks the fields, which takes the focus away. After a failure it goes back to where they were: the question
 * about the counts while it is open, or else the `button` of the form.
 */
export function useFocusAfterFailure(
  error: unknown,
  { form, button, asking }: { form: RefObject<HTMLFormElement | null>; button: string; asking: boolean },
) {
  useEffect(() => {
    if (!error) return;
    const counted = countedProductsOf(error) !== null;
    if (asking) document.querySelector<HTMLElement>(`[role=dialog] ${counted ? "input" : "[type=submit]"}`)?.focus();
    // It is about to open.
    else if (!counted) form.current?.querySelector<HTMLElement>(button)?.focus();
  }, [error, form, button, asking]);
}

/**
 * Someone counted these products at about the time they came in, and only people know whether the count saw them.
 * Nothing is chosen beforehand: a wrong answer leaves the stock wrong. If the API
 * asks again, with other `counted`, only what was counted since then is left to answer.
 */
export function CountedProductsDialog({
  counted: { countedProducts, countsSeen },
  question,
  yes = "Sí, ya estaba",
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
  /** The answer when that count already saw the movement. */
  yes?: string;
  pending: boolean;
  error: unknown;
  submitLabel: string;
  destructive?: boolean;
  onAnswer: (answer: CountedAnswer) => void;
  onClose: () => void;
}) {
  // Of each count: another one of the same product needs another answer.
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [first] = useState(countsSeen);
  const keyOf = ({ id, countNumber, countedAt }: CountedProducts["countedProducts"][number]) =>
    `${id} ${countNumber} ${countedAt}`;
  return (
    <FormDialog
      title={question}
      description={
        countsSeen === first
          ? "Se hizo un conteo por esas fechas. Con tu respuesta el stock queda como es."
          : "Alguien contó mientras respondías. Falta tu respuesta para lo que se contó después."
      }
      pending={pending}
      error={error}
      submitLabel={submitLabel}
      destructive={destructive}
      onClose={onClose}
      onSubmit={() =>
        onAnswer({
          seenIn: countedProducts
            .filter((product) => answers[keyOf(product)] === "yes")
            .map(({ id, countNumber }) => ({ productId: id, countNumber })),
          countsSeen,
        })
      }
    >
      <ul className="divide-y">
        {countedProducts.map((product) => {
          const { code, name, countNumber, countedAt } = product;
          return (
            <li key={keyOf(product)} className="py-3 first:pt-0 last:pb-0">
              <fieldset disabled={pending}>
                {/* All in the legend: a product may be here with two counts. */}
                <legend>
                  <span className="block font-medium">{name}</span>
                  <span className="block text-muted-foreground text-sm tabular-nums">
                    {code} · Conteo N.º {countNumber}, {formatLimaDateTime(countedAt)}
                  </span>
                </legend>
                <div className="mt-1 flex flex-wrap gap-x-6">
                  {[
                    { value: "yes", label: yes },
                    { value: "no", label: "No, todavía no" },
                  ].map(({ value, label }) => (
                    <label key={value} className="flex min-h-11 items-center gap-2">
                      <input
                        type="radio"
                        name={keyOf(product)}
                        value={value}
                        checked={answers[keyOf(product)] === value}
                        onChange={() => setAnswers((current) => ({ ...current, [keyOf(product)]: value }))}
                        required
                        className="size-4 accent-primary"
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
            </li>
          );
        })}
      </ul>
    </FormDialog>
  );
}
