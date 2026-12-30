import { AmountInput } from "@/components/form/amount-input";
import { DateInput } from "@/components/form/date-input";
import { Field, TextField } from "@/components/form/fields";
import { NativeSelect } from "@/components/ui/native-select";
import type { Currency } from "@/lib/amounts";
import { apiErrorStatus, InputError } from "@/lib/api";

export const errorProps = (id: string, error: string | undefined) => ({
  id,
  "aria-invalid": Boolean(error),
  "aria-describedby": error ? `${id}-error` : undefined,
});

/** The form was sent before, its answer was lost, and now it says something else: it must not be saved twice. */
export async function onlyOnce<T>(sent: Promise<T>, message: string): Promise<T> {
  try {
    return await sent;
  } catch (error) {
    if (apiErrorStatus(error) !== 422) throw error;
    throw new InputError(message, { cause: error });
  }
}

interface MoneyTyped<Method extends string> {
  amount: string;
  date: string;
  method: Method | "";
  reference: string;
}

/** How much money, when and how it moved: of a payment or a refund. */
export function MoneyFields<Method extends string>({
  currency,
  value,
  errors,
  labels,
  hint,
  methods,
  readOnly,
  onChange,
}: {
  currency: Currency;
  value: MoneyTyped<Method>;
  errors: { amount?: string; date?: string; method?: string };
  labels: { amount: string; date: string };
  hint: string;
  methods: Readonly<Record<Method, string>>;
  readOnly: boolean;
  onChange: (values: Partial<MoneyTyped<Method>>) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={labels.amount} htmlFor="amount" error={errors.amount} hint={hint}>
        <AmountInput
          {...errorProps("amount", errors.amount)}
          className="h-11 lg:h-9"
          currency={currency}
          value={value.amount}
          readOnly={readOnly}
          onChange={(amount) => onChange({ amount })}
        />
      </Field>
      <Field label={labels.date} htmlFor="date" error={errors.date}>
        <DateInput
          {...errorProps("date", errors.date)}
          className="w-full"
          value={value.date}
          readOnly={readOnly}
          onChange={(date) => onChange({ date })}
        />
      </Field>
      <Field label="Medio de pago" htmlFor="method" error={errors.method}>
        <NativeSelect
          {...errorProps("method", errors.method)}
          className="w-full"
          value={value.method}
          disabled={readOnly}
          onChange={(event) => onChange({ method: event.target.value as Method })}
        >
          <option value="" disabled>
            Elige uno
          </option>
          {Object.entries<string>(methods).map(([method, name]) => (
            <option key={method} value={method}>
              {name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {value.method === "cash" ? null : (
        <TextField
          name="reference"
          label="N.º de operación (opcional)"
          maxLength={100}
          value={value.reference}
          onChange={(event) => onChange({ reference: event.target.value })}
        />
      )}
    </div>
  );
}
