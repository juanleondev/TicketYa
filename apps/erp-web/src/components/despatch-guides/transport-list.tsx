"use client";

import type { UseQueryResult } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { BackLink, EmptyState, ErrorState, PageHeader } from "@/components/common";
import { Section } from "@/components/form/fields";
import { type Confirmation, ConfirmDialog, type KeyOptions } from "@/components/form/save-dialog";
import { Row, RowButton } from "@/components/list/rows";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { parseResponse } from "@/lib/api";
import { canIssueGuides, describeDriver, driverName, GUIDES_PATH } from "@/lib/despatch-guides";
import { useTransport } from "./queries";
import { CarrierDialog, DriverDialog, VehicleDialog } from "./transport-dialogs";

/** Who takes the goods and in what, saved to choose them in the guides. */
export function TransportList() {
  const { company, session } = useWorkspace();
  const allowed = canIssueGuides(session.roles);
  return (
    <>
      <BackLink href={GUIDES_PATH}>Guías</BackLink>
      <PageHeader title="Transporte" description="Guárdalos una vez y elígelos en cada guía de remisión." />
      {!allowed ? (
        <EmptyState title="Tu rol no emite guías" description="Pídele al dueño el rol de ventas o de almacén." />
      ) : !company ? (
        <EmptyState title="Primero registra los datos de tu empresa" description="Están en Configuración, Empresa." />
      ) : (
        <Lists />
      )}
    </>
  );
}

function Lists() {
  const { api } = useWorkspace();
  const { drivers, vehicles, carriers } = useTransport();
  return (
    <div className="grid gap-4">
      <SavedList
        title="Choferes"
        one="chofer"
        query={drivers}
        empty="Todavía no hay choferes."
        nameOf={driverName}
        detailOf={describeDriver}
        dialog={DriverDialog}
        remove={(id, options) => parseResponse(api.drivers[":id"].$delete({ param: { id } }, options))}
      />
      <SavedList
        title="Vehículos"
        one="vehículo"
        query={vehicles}
        empty="Todavía no hay vehículos."
        nameOf={({ plate }) => plate}
        detailOf={({ description }) => description}
        dialog={VehicleDialog}
        remove={(id, options) => parseResponse(api.vehicles[":id"].$delete({ param: { id } }, options))}
      />
      <SavedList
        title="Transportistas"
        one="transportista"
        description="Otras empresas que llevan tus productos."
        query={carriers}
        empty="Todavía no hay transportistas."
        nameOf={({ name }) => name}
        detailOf={({ ruc, mtcNumber }) => [`RUC ${ruc}`, mtcNumber && `MTC ${mtcNumber}`].filter(Boolean).join(" · ")}
        dialog={CarrierDialog}
        remove={(id, options) => parseResponse(api.carriers[":id"].$delete({ param: { id } }, options))}
      />
    </div>
  );
}

function SavedList<Item extends { id: string }>({
  title,
  one,
  description,
  query,
  empty,
  nameOf,
  detailOf,
  dialog: RowDialog,
  remove,
}: {
  title: string;
  one: string;
  description?: string;
  query: UseQueryResult<Item[]>;
  empty: string;
  nameOf: (row: Item) => string;
  detailOf: (row: Item) => string | null;
  dialog: (props: { row?: Item; onClose: () => void }) => ReactNode;
  remove: (id: string, options: KeyOptions) => Promise<unknown>;
}) {
  const [open, setOpen] = useState<{ row?: Item } | { deleting: Confirmation } | null>(null);
  const close = () => setOpen(null);
  const askToDelete = (row: Item) =>
    setOpen({
      deleting: {
        title: `Eliminar ${nameOf(row)}`,
        description: "Ya no podrás elegirlo en guías nuevas. Las que ya emitiste no cambian.",
        label: `Eliminar ${one}`,
        destructive: true,
        run: (options) => remove(row.id, options),
      },
    });
  return (
    <Section
      title={title}
      description={description}
      actions={
        <Button variant="outline" size="lg" className="h-11 lg:h-9" onClick={() => setOpen({})}>
          <PlusIcon /> Agregar {one}
        </Button>
      }
    >
      {query.isError ? (
        // Also over the rows: they may be from before the last change.
        <div className="mb-4 last:mb-0">
          <ErrorState error={query.error} onRetry={query.refetch} />
        </div>
      ) : null}
      {query.data ? (
        query.data.length === 0 ? (
          <p className="text-muted-foreground text-sm">{empty}</p>
        ) : (
          <ul aria-label={title} className="divide-y rounded-lg border">
            {query.data.map((row) => (
              <Row
                key={row.id}
                actions={
                  <>
                    <RowButton name={nameOf(row)} onClick={() => setOpen({ row })}>
                      Editar
                    </RowButton>
                    <RowButton name={nameOf(row)} onClick={() => askToDelete(row)}>
                      Eliminar
                    </RowButton>
                  </>
                }
              >
                <span className="wrap-anywhere font-medium">{nameOf(row)}</span>
                <span className="text-muted-foreground tabular-nums empty:hidden">{detailOf(row)}</span>
              </Row>
            ))}
          </ul>
        )
      ) : query.isError ? null : (
        <Skeleton className="h-12 w-full" role="status" aria-label="Cargando" />
      )}
      {open === null ? null : "deleting" in open ? (
        <ConfirmDialog confirmation={open.deleting} onClose={close} />
      ) : (
        <RowDialog row={open.row} onClose={close} />
      )}
    </Section>
  );
}
