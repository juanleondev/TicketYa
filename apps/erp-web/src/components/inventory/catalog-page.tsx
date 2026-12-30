"use client";

import type { UseQueryResult } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { EmptyState, ErrorState, PageHeader } from "@/components/common";
import { FormDialog, TextField } from "@/components/form/fields";
import {
  type Confirmation,
  ConfirmDialog,
  type KeyOptions,
  NOT_BLANK,
  newKey,
  useSave,
} from "@/components/form/save-dialog";
import { SearchFilter } from "@/components/list/list-filters";
import { Row, RowButton } from "@/components/list/rows";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorStatus, InputError } from "@/lib/api";
import { text } from "@/lib/forms";
import { canEditProducts } from "@/lib/products";
import { plainText } from "@/lib/text";

/** Draws a dialog, given how to close it. */
export type OpenDialog = (dialog: (onClose: () => void) => ReactNode) => void;

export interface CatalogTools {
  canEdit: boolean;
  open: OpenDialog;
  /** The same, for a dialog that adds a row. */
  add: OpenDialog;
  confirm: (confirmation: Confirmation) => void;
  /** Whether a name has what is being searched, without case or accents. */
  matches: (name: string) => boolean;
}

/** The frame of the short lists that classify the products. The API gives them whole, so they are searched here. */
export function CatalogPage({
  title,
  description,
  addLabel,
  addDialog,
  queries,
  empty,
  search,
  isEmpty,
  children,
}: {
  title: string;
  description: string;
  addLabel: string;
  addDialog: (onClose: () => void) => ReactNode;
  queries: readonly UseQueryResult[];
  empty: { title: string; description: string };
  search: string;
  isEmpty: boolean;
  /** The rows found, or null when there are none. */
  children: (tools: CatalogTools) => ReactNode;
}) {
  const { company, session } = useWorkspace();
  const canEdit = canEditProducts(session);
  const [dialog, setDialog] = useState<ReactNode>(null);
  const open: OpenDialog = (draw) => setDialog(draw(() => setDialog(null)));
  const [q, setQ] = useState("");
  // A new one empties the search field, which owns what is typed.
  const [searchKey, setSearchKey] = useState(0);
  /** For new rows: a search in place would hide them. */
  const add: OpenDialog = (draw) => {
    setQ("");
    setSearchKey((key) => key + 1);
    open(draw);
  };
  const words = plainText(q).split(" ").filter(Boolean);
  const failed = queries.filter((query) => query.isError);
  const loaded = queries.every((query) => query.data !== undefined);

  const rows =
    loaded && !isEmpty
      ? children({
          canEdit,
          open,
          add,
          confirm: (confirmation) => open((onClose) => <ConfirmDialog confirmation={confirmation} onClose={onClose} />),
          matches: (name) => words.every((word) => plainText(name).includes(word)),
        })
      : null;

  return (
    <>
      <PageHeader
        title={title}
        description={description}
        actions={
          canEdit && company ? (
            <Button size="lg" onClick={() => add(addDialog)}>
              <PlusIcon /> {addLabel}
            </Button>
          ) : null
        }
      />
      {!company ? (
        <EmptyState title="Primero registra los datos de tu empresa" description="Están en Configuración, Empresa." />
      ) : (
        <div className="grid gap-4">
          {failed[0] ? (
            <ErrorState error={failed[0].error} onRetry={() => failed.map((query) => query.refetch())} />
          ) : null}
          {loaded ? (
            <>
              <SearchFilter key={searchKey} label={search} onChange={setQ} />
              {isEmpty ? (
                <EmptyState {...empty} />
              ) : (
                (rows ?? <EmptyState title="No hay resultados" description="Prueba con otra búsqueda." />)
              )}
            </>
          ) : failed[0] ? null : (
            <div role="status" aria-label="Cargando">
              <Skeleton className="h-80 w-full" />
            </div>
          )}
        </div>
      )}
      {dialog}
    </>
  );
}

export interface Attempt {
  /** The same key every time: with another one, correcting a name whose answer was lost would add a second row. */
  options: KeyOptions;
  /** An earlier attempt may have been saved without us knowing: send it even if it looks unchanged. */
  unsure: boolean;
}

/** Adds a row, or edits the one named `defaultName`. */
export function NameDialog({
  title,
  submitLabel,
  defaultName,
  maxLength = 120,
  save,
  onClose,
  children,
}: {
  title: string;
  submitLabel: string;
  defaultName?: string;
  maxLength?: number;
  save: (name: string, attempt: Attempt, data: FormData) => Promise<unknown>;
  onClose: () => void;
  /** More fields, given whether it is saving. */
  children?: (pending: boolean) => ReactNode;
}) {
  const [attempt, setAttempt] = useState<Attempt>(() => ({ options: newKey(), unsure: false }));
  const state = useSave(async (data) => {
    try {
      return await save(text(data, "name"), attempt, data);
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
  return (
    <FormDialog title={title} submitLabel={submitLabel} {...state}>
      <TextField name="name" label="Nombre" defaultValue={defaultName} required {...NOT_BLANK} maxLength={maxLength} />
      {children?.(state.pending)}
    </FormDialog>
  );
}

export function CatalogRow({
  name,
  detail,
  canEdit,
  onEdit,
  onDelete,
}: {
  name: string;
  detail?: string;
  canEdit: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <Row
      actions={
        canEdit ? (
          <>
            <RowButton name={name} onClick={onEdit}>
              Editar
            </RowButton>
            <RowButton name={name} onClick={onDelete}>
              Eliminar
            </RowButton>
          </>
        ) : null
      }
    >
      <span className="wrap-anywhere font-medium">{name}</span>
      {detail ? <span className="text-muted-foreground">{detail}</span> : null}
    </Row>
  );
}
