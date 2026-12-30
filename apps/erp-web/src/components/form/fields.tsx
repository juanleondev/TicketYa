"use client";

import { Loader2Icon } from "lucide-react";
import { type ComponentProps, createContext, type ReactNode, useContext, useEffect, useState } from "react";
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
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { apiErrorMessage } from "@/lib/api";
import { moveWithKeys } from "./form-keys";
import { useLeaveGuard } from "./leave-guard";

/**
 * Label, control and hint, or what is wrong. `children` must have the id `htmlFor`, and with an
 * `error` also `aria-invalid` and `aria-describedby={`${htmlFor}-error`}`.
 */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid content-start gap-1.5">
      <label htmlFor={htmlFor} className="font-medium text-sm">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : hint ? (
        <p className="text-muted-foreground text-xs">{hint}</p>
      ) : null}
    </div>
  );
}

/** Whether the dialog around is saving: what is typed then would be lost when it closes. */
const SavingContext = createContext(false);

/** A text field of a form. Its `name` is also its id. */
export function TextField({
  name,
  label,
  hint,
  readOnly,
  ...props
}: { name: string; label: string; hint?: string } & ComponentProps<"input">) {
  const saving = useContext(SavingContext);
  return (
    <Field label={label} htmlFor={name} hint={hint}>
      <Input
        id={name}
        name={name}
        autoComplete="off"
        className="h-11 lg:h-9"
        readOnly={readOnly || saving}
        {...props}
      />
    </Field>
  );
}

export interface Named {
  id: string;
  name: string;
}

/** To choose one of a list, or none. Its `name` is also its id. */
export function SelectField({
  name,
  label,
  hint,
  options,
  empty = "Sin elegir",
  ...props
}: { name: string; label: string; hint?: string; options: readonly Named[]; empty?: string } & Omit<
  ComponentProps<"select">,
  "size"
>) {
  return (
    <Field label={label} htmlFor={name} hint={hint}>
      <NativeSelect id={name} name={name} className="h-11 w-full lg:h-9" {...props}>
        <NativeSelectOption value="">{props.required ? "Elige una" : empty}</NativeSelectOption>
        {options.map((option) => (
          <NativeSelectOption key={option.id} value={option.id}>
            {option.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  );
}

export function FormError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-destructive text-sm">
      {apiErrorMessage(error)}
    </p>
  );
}

export function SaveButton({
  pending,
  disabled = false,
  children,
}: {
  pending: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Button type="submit" size="lg" className="h-11 lg:h-9" disabled={pending || disabled}>
      {pending ? <Loader2Icon className="animate-spin" aria-hidden /> : null}
      {children}
    </Button>
  );
}

/**
 * A dialog that a press outside does not close, nor anything while it is saving. With something typed
 * it asks before closing. Mount it to open it.
 */
export function FormDialog({
  title,
  description,
  pending,
  error,
  onClose,
  onSubmit,
  submitLabel,
  destructive = false,
  children,
}: {
  title: string;
  description?: string;
  pending: boolean;
  error: unknown;
  onClose: () => void;
  onSubmit: (data: FormData) => void;
  submitLabel: string;
  destructive?: boolean;
  children?: ReactNode;
}) {
  // The second tap of a double one may land on the button that confirms, before anyone read it.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 500);
    return () => clearTimeout(timer);
  }, []);
  const [changed, setChanged] = useState(false);
  const guard = useLeaveGuard(changed);
  return (
    <Dialog
      open
      // A second click on the button that opened it, or a stray one, must not lose what was typed.
      disablePointerDismissal
      onOpenChange={(open) => (open || pending ? undefined : guard.ask(onClose))}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <form
          className="grid gap-4"
          onKeyDown={moveWithKeys}
          onChange={() => setChanged(true)}
          onSubmit={(event) => {
            event.preventDefault();
            // Drawn inside of another form, it would send that one too.
            event.stopPropagation();
            if (!pending) onSubmit(new FormData(event.currentTarget));
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>
          <SavingContext value={pending}>{children}</SavingContext>
          <FormError error={error} />
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" onClick={() => guard.ask(onClose)} disabled={pending}>
              Cancelar
            </Button>
            <Button
              type="submit"
              variant={destructive ? "destructive" : "default"}
              size="lg"
              disabled={pending || !ready}
            >
              {pending ? <Loader2Icon className="animate-spin" aria-hidden /> : null}
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
        {guard.dialog}
      </DialogContent>
    </Dialog>
  );
}

/** A titled block of a settings screen. */
export function Section({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="rounded-xl border bg-card p-4 md:p-6">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold text-lg">{title}</h2>
          {description ? <p className="mt-1 max-w-prose text-muted-foreground text-sm">{description}</p> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
