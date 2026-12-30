import { FormDialog, TextField } from "@/components/form/fields";
import { type KeyOptions, useSave } from "@/components/form/save-dialog";
import { text } from "@/lib/forms";
import { useSaveKey } from "@/lib/save-key";

/** Voids a payment or a refund, with a reason. */
export function VoidDialog({
  send,
  onClose,
  ...texts
}: {
  title: string;
  description: string;
  submitLabel: string;
  send: (json: { reason: string }, options: KeyOptions) => Promise<unknown>;
  onClose: () => void;
}) {
  const saveKey = useSaveKey();
  const save = useSave((data) => {
    const json = { reason: text(data, "reason") };
    return send(json, saveKey(json));
  }, onClose);
  return (
    <FormDialog destructive {...texts} {...save}>
      <TextField
        name="reason"
        label="Motivo"
        required
        maxLength={300}
        pattern="\s*\S.*\S.*\S\s*"
        title="Escribe al menos 3 letras."
      />
    </FormDialog>
  );
}
