"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CountDetail, ImportCountRequest } from "@ticketya/erp-api/schemas/stock-counts";
import { useState } from "react";
import { Field, FormDialog, TextField } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { InputError, parseResponse } from "@/lib/api";
import {
  CODE_TYPES,
  type CodeType,
  countRows,
  MAX_ROWS,
  problemsOf,
  type RowProblem,
  readTable,
  type Table,
} from "@/lib/count-import";
import { text } from "@/lib/forms";
import { useSaveKey } from "@/lib/save-key";
import { refreshStock } from "./refresh-stock";

const MAX_FILE = 5 * 1024 * 1024;

async function readFile(file: File): Promise<Table & { sheet: string }> {
  if (file.size > MAX_FILE) throw new InputError("El archivo pesa más de 5 MB. Deja solo la hoja del conteo.");
  const { NotXlsxError, readXlsx } = await import("@ticketya/shared/xlsx-read");
  try {
    const sheet = readXlsx(new Uint8Array(await file.arrayBuffer()));
    if (sheet.rows.length === 0) throw new InputError(`La primera hoja, "${sheet.name}", está vacía.`);
    return { ...readTable(sheet), sheet: sheet.name };
  } catch (error) {
    if (error instanceof InputError) throw error;
    if (error instanceof NotXlsxError) {
      throw new InputError("No es un Excel que podamos leer. Ábrelo y guárdalo como .xlsx, sin contraseña.");
    }
    throw new InputError("No pudimos leer el archivo. Vuelve a elegirlo.");
  }
}

const rowsText = (count: number) => (count === 1 ? "1 fila" : `${count.toLocaleString("es-PE")} filas`);

/** Saves in the count what an Excel says, all of it or nothing, with the rows to fix. */
export function ImportDialog({
  count,
  onClose,
  onSaved,
}: {
  count: CountDetail;
  onClose: () => void;
  onSaved: (products: number) => void;
}) {
  const { api } = useWorkspace();
  const client = useQueryClient();
  const keyOf = useSaveKey();
  const [columns, setColumns] = useState<{ code: number | null; quantity: number | null }>();
  const [codeType, setCodeType] = useState<CodeType>("any");
  const [replace, setReplace] = useState(false);
  const file = useMutation({
    mutationFn: readFile,
    onSuccess: (table) => {
      setColumns({ code: table.code, quantity: table.quantity });
      setCodeType(table.codeType);
    },
  });
  const table = file.data;
  const { code = null, quantity = null } = columns ?? {};
  const read = table && code !== null && quantity !== null ? countRows(table, { code, quantity }) : null;
  const save = useMutation({
    mutationFn: ({ json }: { json: ImportCountRequest; numbers: readonly number[] }) =>
      parseResponse(api["stock-counts"][":id"].import.$post({ param: { id: count.id }, json }, keyOf(json))),
    onSuccess: ({ saved, problems }) => {
      if (problems.length === 0) onSaved(saved);
    },
    onSettled: () => {
      refreshStock(client);
      client.invalidateQueries({ queryKey: ["stock-count-line", count.id] });
      return client.invalidateQueries({ queryKey: ["stock-count", count.id] });
    },
  });
  const answer = save.data && save.variables ? save.data : null;
  const problems = read?.problems.length
    ? read.problems
    : answer
      ? problemsOf(answer, save.variables?.numbers ?? [])
      : [];
  const counted = answer?.problems.some(({ problem }) => problem === "already_counted") ?? false;
  const tooMany = read !== null && read.rows.length > MAX_ROWS;

  function submit(data: FormData) {
    if (!read || read.problems.length > 0 || read.rows.length === 0 || tooMany) return;
    save.mutate({
      json: {
        rows: read.rows,
        codeType,
        // Always the time of Lima.
        countedAt: new Date(`${text(data, "countedAt")}:00-05:00`).toISOString(),
        replace,
      },
      numbers: read.numbers,
    });
  }
  /** Another answer to come: the last one was about something else. */
  function change(update: () => void) {
    save.reset();
    setReplace(false);
    update();
  }
  const columnField = (name: "code" | "quantity", label: string) => (
    <Field label={label} htmlFor={`import-${name}`}>
      <NativeSelect
        id={`import-${name}`}
        className="h-11 w-full lg:h-9"
        required
        disabled={save.isPending}
        value={columns?.[name] ?? ""}
        onChange={({ target: { value } }) =>
          change(() => setColumns({ code, quantity, [name]: value === "" ? null : Number(value) }))
        }
      >
        <NativeSelectOption value="">Elige una</NativeSelectOption>
        {table?.names.map((option, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two columns may have the same name, and they do not move.
          <NativeSelectOption key={index} value={index}>
            {option}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  );

  return (
    <FormDialog
      title="Importar de Excel"
      description="Con el código de cada producto y cuánto hay. Puedes exportar la lista de este conteo, llenar la columna Contado e importarla."
      pending={save.isPending || file.isPending}
      error={file.error ?? save.error}
      onClose={onClose}
      onSubmit={submit}
      submitLabel="Importar"
    >
      <Field label="Archivo" htmlFor="import-file" hint={table ? `Se lee la hoja "${table.sheet}".` : "Un .xlsx."}>
        <Input
          id="import-file"
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="h-11 content-center"
          required
          disabled={save.isPending}
          onClick={(event) => {
            // So that choosing the same file, once it is fixed, reads it again.
            event.currentTarget.value = "";
          }}
          onChange={({ target }) => {
            const chosen = target.files?.[0];
            change(() => (chosen ? file.mutate(chosen) : file.reset()));
          }}
        />
      </Field>
      {table ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            {columnField("code", "Columna del código")}
            {columnField("quantity", "Columna de lo contado")}
          </div>
          <Field label="Qué código es" htmlFor="import-type">
            <NativeSelect
              id="import-type"
              className="h-11 w-full lg:h-9"
              disabled={save.isPending}
              value={codeType}
              onChange={({ target }) => change(() => setCodeType(target.value as CodeType))}
            >
              {Object.entries(CODE_TYPES).map(([value, label]) => (
                <NativeSelectOption key={value} value={value}>
                  {label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <TextField
            name="countedAt"
            label="Cuándo se contó"
            type="datetime-local"
            required
            hint="Lo que se vendió después de esa hora no aparece como diferencia."
          />
        </>
      ) : null}
      {read ? (
        <p className="text-sm tabular-nums">
          {read.rows.length === 0
            ? "Ninguna fila tiene código y cantidad."
            : `${rowsText(read.rows.length)} para importar.`}
          {read.blank > 0 ? ` ${rowsText(read.blank)} sin cantidad: esos productos siguen como están.` : ""}
        </p>
      ) : null}
      {tooMany ? (
        <p role="alert" className="text-destructive text-sm">
          Son más de {MAX_ROWS.toLocaleString("es-PE")} filas. Divide el archivo en dos.
        </p>
      ) : null}
      {problems.length > 0 ? <Problems problems={problems} /> : null}
      {counted ? (
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={replace}
            onChange={({ target }) => setReplace(target.checked)}
          />
          Reemplazar lo que ya se contó con lo del archivo
        </label>
      ) : null}
    </FormDialog>
  );
}

/** How many are drawn. Fixing the first ones usually fixes the rest. */
const SHOWN = 200;

const Problems = ({ problems }: { problems: readonly RowProblem[] }) => (
  <div role="alert" className="grid gap-2 text-sm">
    <p className="text-destructive">
      No se importó nada: hay {rowsText(problems.length)} por revisar. Corrige el archivo y vuelve a elegirlo.
    </p>
    <ul aria-label="Filas por revisar" className="max-h-56 divide-y overflow-y-auto rounded-lg border">
      {problems.slice(0, SHOWN).map(({ number, code, problem }) => (
        <li key={number} className="px-3 py-2">
          <span className="font-medium tabular-nums">
            Fila {number}
            {code ? ` · ${code}` : ""}
          </span>
          <span className="block break-words text-muted-foreground">{problem}</span>
        </li>
      ))}
    </ul>
    {problems.length > SHOWN ? (
      <p className="text-muted-foreground">Y {rowsText(problems.length - SHOWN)} más.</p>
    ) : null}
  </div>
);
