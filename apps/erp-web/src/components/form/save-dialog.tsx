"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiErrorStatus, InputError } from "@/lib/api";
import { FormDialog } from "./fields";

/** `required` accepts a text of only spaces. */
export const NOT_BLANK = { pattern: ".*\\S.*", title: "Escribe un nombre." };

/** For a `FormDialog`: closes it once the screen shows the change. */
export function useSave(run: (data: FormData) => Promise<unknown>, onClose: () => void) {
  const queryClient = useQueryClient();
  // Nothing saved here changes the stores, and waiting for them would keep the dialog locked.
  const refresh = () => {
    // Lists and products out of sight are dropped: they would show the old names for a moment.
    for (const key of ["list", "product"]) queryClient.removeQueries({ queryKey: [key], type: "inactive" });
    return queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== "stores" });
  };
  const { mutate, isPending, error } = useMutation({
    mutationFn: run,
    onSuccess: async () => {
      await refresh();
      onClose();
    },
    // It may be refused for something this screen does not show yet. An `InputError` was not sent, unless it
    // explains an answer: its `cause`.
    onError: (error) => {
      if (!(error instanceof InputError) || error.cause) refresh();
    },
  });
  return { onSubmit: (data: FormData) => mutate(data), pending: isPending, error, onClose };
}

export interface KeyOptions {
  headers: { "Idempotency-Key": string };
}
export const newKey = (): KeyOptions => ({ headers: { "Idempotency-Key": crypto.randomUUID() } });

export interface Attempt {
  /** The same key every time: with another one, correcting something whose answer was lost would add a second row. */
  options: KeyOptions;
  /** An earlier attempt may have been saved without us knowing: send it even if it looks unchanged. */
  unsure: boolean;
}

/** `useSave` for a dialog that adds or edits a row, which may be sent several times. */
export function useSaveRow(save: (data: FormData, attempt: Attempt) => Promise<unknown>, onClose: () => void) {
  const [attempt, setAttempt] = useState<Attempt>(() => ({ options: newKey(), unsure: false }));
  return useSave(async (data) => {
    try {
      return await save(data, attempt);
    } catch (error) {
      const status = apiErrorStatus(error) ?? 500;
      if (status === 422) {
        throw new InputError("Ya se registró con lo que escribiste antes. Cierra esta ventana y edítalo en la lista.", {
          cause: error,
        });
      }
      if (status >= 500) setAttempt((before) => ({ ...before, unsure: true }));
      throw error;
    }
  }, onClose);
}

export interface Confirmation {
  title: string;
  description: string;
  label: string;
  destructive?: boolean;
  /** `options` has the same key in every attempt: repeating one whose answer was lost answers the same. */
  run: (options: KeyOptions) => Promise<unknown>;
}

export function ConfirmDialog({
  confirmation: { run, label, ...texts },
  onClose,
}: {
  confirmation: Confirmation;
  onClose: () => void;
}) {
  const [options] = useState(newKey);
  const save = useSave(() => run(options), onClose);
  return <FormDialog submitLabel={label} {...texts} {...save} />;
}
