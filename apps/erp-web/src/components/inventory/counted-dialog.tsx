"use client";

import { FormDialog } from "@/components/form/fields";
import { apiErrorMessage, apiErrorStatus } from "@/lib/api";

/** The API does not know whether a count of stock already had what is being registered. */
export const asksAboutCounts = (error: unknown) =>
  apiErrorStatus(error) === 409 && apiErrorMessage(error).includes("Indica si ese conteo ya incluía");

/**
 * Asks which products a count already had in, or already out if they are `leaving`. Those must not move twice.
 * The API only names one of them, so all are listed: marking one that nobody counted changes nothing.
 */
export function CountedDialog({
  question,
  products,
  leaving = false,
  pending,
  error,
  onAnswer,
  onClose,
}: {
  question: string;
  products: readonly { id: string; code: string; name: string }[];
  leaving?: boolean;
  pending: boolean;
  error: unknown;
  onAnswer: (countedProductIds: string[]) => void;
  onClose: () => void;
}) {
  const unique = [...new Map(products.map((product) => [product.id, product])).values()];
  return (
    <FormDialog
      title={leaving ? "¿El conteo ya descontaba estos productos?" : "¿El conteo ya incluía estos productos?"}
      description={question}
      pending={pending}
      error={error}
      onClose={onClose}
      onSubmit={(data) => onAnswer(data.getAll("counted").map(String))}
      submitLabel="Registrar"
    >
      <p className="text-sm">
        {leaving
          ? "Marca los que ya habían salido del almacén cuando se contaron: su stock no bajará. Si no marcas ninguno, todos se restan de lo contado."
          : "Marca los que ya estaban en el almacén cuando se contaron: su stock no aumentará. Si no marcas ninguno, todos se suman a lo contado."}
      </p>
      <fieldset disabled={pending} className="max-h-72 overflow-y-auto">
        {unique.map(({ id, code, name }) => (
          <label key={id} className="flex min-h-11 items-center gap-3 border-b py-1 text-sm last:border-b-0">
            <input type="checkbox" name="counted" value={id} className="size-4 shrink-0 accent-primary" />
            <span className="min-w-0">
              <span className="wrap-anywhere block">{name}</span>
              <span className="block text-muted-foreground text-xs tabular-nums">{code}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </FormDialog>
  );
}
