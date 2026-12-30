import type { ComponentProps } from "react";
import type { Field } from "@/components/form/fields";
import { Input } from "@/components/ui/input";

/** What the forms of purchases and of their credit notes share. */
export const CONTROL = "h-11 lg:h-9";
export const DATE = "w-full [&_input]:h-11 lg:[&_input]:h-9";

export const Text = ({ onText, ...props }: { onText: (text: string) => void } & ComponentProps<"input">) => (
  <Input autoComplete="off" className={CONTROL} {...props} onChange={(event) => onText(event.target.value)} />
);

export const Total = ({ label, children }: { label: string; children: string }) => (
  <div className="flex justify-between gap-4">
    <span>{label}</span>
    <span className="tabular-nums">{children}</span>
  </div>
);

export function TotalField({
  label,
  name,
  hint,
  error,
  children,
}: Pick<ComponentProps<typeof Field>, "label" | "hint" | "error" | "children"> & { name: string }) {
  return (
    <div className="grid grid-cols-[1fr_9rem] items-center gap-x-4 gap-y-1">
      <label htmlFor={name}>{label}</label>
      {children}
      {error ? (
        <p id={`${name}-error`} role="alert" className="col-span-2 text-destructive text-xs">
          {error}
        </p>
      ) : hint ? (
        <p className="col-span-2 text-muted-foreground text-xs">{hint}</p>
      ) : null}
    </div>
  );
}
