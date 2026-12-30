"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MAX_DOCUMENT_NUMBER } from "@ticketya/erp-api/schemas/document-series";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { EmptyState, ErrorState, PageHeader } from "@/components/common";
import { Section } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { parseResponse } from "@/lib/api";
import {
  type Branch,
  BranchDialog,
  type Confirmation,
  ConfirmDialog,
  DOCUMENT_TYPES,
  NewSeriesDialog,
  type Series,
  SeriesNumberDialog,
  useStores,
  type Warehouse,
  WarehouseDialog,
} from "./branch-dialogs";

/** Draws a dialog, given how to close it. */
type OpenDialog = (dialog: (onClose: () => void) => ReactNode) => void;

const ALL = { query: { includeInactive: "true" as const } };

export function BranchSettings() {
  const { api, company, session } = useWorkspace();
  const canEdit = session.roles.includes("owner");
  const [dialog, setDialog] = useState<ReactNode>(null);
  const open: OpenDialog = (draw) => setDialog(draw(() => setDialog(null)));

  const queryClient = useQueryClient();
  const enabled = company !== null;
  const branches = useQuery({
    enabled,
    queryKey: ["branches", "all"],
    queryFn: async () => (await parseResponse(api.branches.$get(ALL))).branches,
  });
  const warehouses = useQuery({
    enabled,
    queryKey: ["warehouses", "all"],
    queryFn: async () => (await parseResponse(api.warehouses.$get(ALL))).warehouses,
  });
  const series = useQuery({
    enabled,
    queryKey: ["document-series", "all"],
    queryFn: async () => (await parseResponse(api["document-series"].$get(ALL))).series,
  });
  const stores = useStores(enabled && canEdit);
  // Also when there is an older list: it may lack what was just saved.
  const failed = [branches, warehouses, series].filter((query) => query.isError);

  const failure = failed[0] ? (
    <ErrorState error={failed[0].error} onRetry={() => queryClient.invalidateQueries()} />
  ) : null;

  return (
    <>
      <PageHeader
        title="Sucursales"
        description="Cada sucursal tiene sus almacenes y sus propias series de comprobantes."
        actions={
          canEdit && company ? (
            <Button
              size="lg"
              onClick={() => open((onClose) => <BranchDialog branches={branches.data ?? []} onClose={onClose} />)}
            >
              Agregar sucursal
            </Button>
          ) : null
        }
      />
      {!company ? (
        <EmptyState
          title={canEdit ? "Primero registra tu empresa" : "Pide al dueño que registre los datos de la empresa"}
          description="Al registrarla creamos tu primera sucursal, con su almacén y sus series."
          action={
            canEdit ? (
              <Link href="/settings/company" className={buttonVariants({ variant: "outline", size: "lg" })}>
                Ir a Empresa
              </Link>
            ) : null
          }
        />
      ) : branches.data && warehouses.data && series.data ? (
        <div className="grid gap-6">
          {failure}
          {branches.data.map((branch) => (
            <BranchSection
              key={branch.id}
              branch={branch}
              branches={branches.data}
              store={stores.data?.find(({ id }) => id === branch.storeId)?.name}
              warehouses={warehouses.data.filter(({ branchId }) => branchId === branch.id)}
              series={series.data.filter(({ branchId }) => branchId === branch.id)}
              canEdit={canEdit}
              open={open}
            />
          ))}
        </div>
      ) : (
        (failure ?? (
          <div role="status" aria-label="Cargando">
            <Skeleton className="h-80 w-full" />
          </div>
        ))
      )}
      {dialog}
    </>
  );
}

function BranchSection({
  branch,
  branches,
  store,
  warehouses,
  series,
  canEdit,
  open,
}: {
  branch: Branch;
  branches: Branch[];
  /** Name of its TicketYa store, when it is known. */
  store: string | undefined;
  warehouses: Warehouse[];
  series: Series[];
  canEdit: boolean;
  open: OpenDialog;
}) {
  const { api } = useWorkspace();
  // A closed branch can only be opened again.
  const editable = canEdit && branch.active;
  const confirm = (confirmation: Confirmation) =>
    open((onClose) => <ConfirmDialog confirmation={confirmation} onClose={onClose} />);
  const setBranchActive = (active: boolean) => () =>
    parseResponse(api.branches[":id"].$patch({ param: { id: branch.id }, json: { active } }));
  const updateWarehouse = (id: string, json: { active: boolean } | { isDefault: true }) => () =>
    parseResponse(api.warehouses[":id"].$patch({ param: { id }, json }));
  const setSeriesActive = (id: string, active: boolean) => () =>
    parseResponse(api["document-series"][":id"].$patch({ param: { id }, json: { active } }));

  return (
    <Section
      title={branch.name}
      description={[
        branch.active ? null : "Desactivada",
        `Establecimiento ${branch.establishmentCode}`,
        branch.address,
        branch.ubigeo && `Ubigeo ${branch.ubigeo}`,
        branch.phone && `Tel. ${branch.phone}`,
        store && `Tienda de TicketYa: ${store}`,
      ]
        .filter(Boolean)
        .join(" · ")}
      actions={
        editable ? (
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="lg"
              onClick={() => open((onClose) => <BranchDialog branch={branch} branches={branches} onClose={onClose} />)}
            >
              Editar
            </Button>
            <Button
              variant="ghost"
              size="lg"
              onClick={() =>
                confirm({
                  title: `Desactivar ${branch.name}`,
                  description:
                    "Nadie podrá vender ni emitir comprobantes en ella. Sus datos se conservan y puedes reactivarla.",
                  label: "Desactivar sucursal",
                  destructive: true,
                  run: setBranchActive(false),
                })
              }
            >
              Desactivar
            </Button>
          </div>
        ) : canEdit ? (
          <Button
            variant="outline"
            size="lg"
            onClick={() =>
              confirm({
                title: `Reactivar ${branch.name}`,
                description: "Volverá a estar disponible para todos.",
                label: "Reactivar sucursal",
                run: setBranchActive(true),
              })
            }
          >
            Reactivar
          </Button>
        ) : null
      }
    >
      <div className="grid gap-6">
        <Rows
          title="Almacenes"
          add={
            editable ? (
              <Button
                variant="outline"
                size="lg"
                onClick={() => open((onClose) => <WarehouseDialog branch={branch} onClose={onClose} />)}
              >
                Agregar almacén
              </Button>
            ) : null
          }
        >
          {warehouses.map((warehouse) => (
            <Row
              key={warehouse.id}
              inactive={warehouse.active ? null : "Desactivado"}
              actions={
                editable ? (
                  <>
                    <RowButton
                      name={warehouse.name}
                      onClick={() =>
                        open((onClose) => <WarehouseDialog branch={branch} warehouse={warehouse} onClose={onClose} />)
                      }
                    >
                      Editar
                    </RowButton>
                    {warehouse.active && !warehouse.isDefault ? (
                      <>
                        <RowButton
                          name={warehouse.name}
                          onClick={() =>
                            confirm({
                              title: `Hacer principal a ${warehouse.name}`,
                              description: `Las ventas de ${branch.name} descontarán su stock de este almacén.`,
                              label: "Hacer principal",
                              run: updateWarehouse(warehouse.id, { isDefault: true }),
                            })
                          }
                        >
                          Hacer principal
                        </RowButton>
                        <RowButton
                          name={warehouse.name}
                          onClick={() =>
                            confirm({
                              title: `Desactivar ${warehouse.name}`,
                              description: "Ya no podrás mover stock en él. Puedes reactivarlo cuando quieras.",
                              label: "Desactivar almacén",
                              destructive: true,
                              run: updateWarehouse(warehouse.id, { active: false }),
                            })
                          }
                        >
                          Desactivar
                        </RowButton>
                      </>
                    ) : null}
                    {warehouse.active ? null : (
                      <RowButton
                        name={warehouse.name}
                        onClick={() =>
                          confirm({
                            title: `Reactivar ${warehouse.name}`,
                            description: "Volverá a estar disponible para mover stock.",
                            label: "Reactivar almacén",
                            run: updateWarehouse(warehouse.id, { active: true }),
                          })
                        }
                      >
                        Reactivar
                      </RowButton>
                    )}
                  </>
                ) : null
              }
            >
              <span className="font-medium">{warehouse.name}</span>
              {warehouse.isDefault ? <Badge variant="secondary">Principal</Badge> : null}
            </Row>
          ))}
        </Rows>
        <Rows
          title="Series"
          add={
            editable ? (
              <Button
                variant="outline"
                size="lg"
                onClick={() => open((onClose) => <NewSeriesDialog branch={branch} onClose={onClose} />)}
              >
                Agregar serie
              </Button>
            ) : null
          }
        >
          {series.map((row) => (
            <Row
              key={row.id}
              inactive={row.active ? null : "Desactivada"}
              actions={
                editable ? (
                  <>
                    {row.nextNumber > MAX_DOCUMENT_NUMBER ? null : (
                      <RowButton
                        name={row.series}
                        onClick={() => open((onClose) => <SeriesNumberDialog series={row} onClose={onClose} />)}
                      >
                        Cambiar número
                      </RowButton>
                    )}
                    <RowButton
                      name={row.series}
                      onClick={() =>
                        confirm(
                          row.active
                            ? {
                                title: `Desactivar ${row.series}`,
                                description: `${branch.name} no podrá emitir este comprobante hasta que actives otra serie: ${DOCUMENT_TYPES[row.type]}.`,
                                label: "Desactivar serie",
                                destructive: true,
                                run: setSeriesActive(row.id, false),
                              }
                            : {
                                title: `Reactivar ${row.series}`,
                                description: `${branch.name} la usará para: ${DOCUMENT_TYPES[row.type]}.`,
                                label: "Reactivar serie",
                                run: setSeriesActive(row.id, true),
                              },
                        )
                      }
                    >
                      {row.active ? "Desactivar" : "Reactivar"}
                    </RowButton>
                    {row.lastNumber === null ? (
                      <RowButton
                        name={row.series}
                        onClick={() =>
                          confirm({
                            title: `Eliminar ${row.series}`,
                            description: row.active
                              ? `${branch.name} no podrá emitir este comprobante hasta que agregues otra serie: ${DOCUMENT_TYPES[row.type]}.`
                              : "Todavía no tiene comprobantes, así que puedes eliminarla.",
                            label: "Eliminar serie",
                            destructive: true,
                            run: () => parseResponse(api["document-series"][":id"].$delete({ param: { id: row.id } })),
                          })
                        }
                      >
                        Eliminar
                      </RowButton>
                    ) : null}
                  </>
                ) : null
              }
            >
              <span className="w-12 font-medium tabular-nums">{row.series}</span>
              <span>{DOCUMENT_TYPES[row.type]}</span>
              <span className="text-muted-foreground tabular-nums">
                {row.nextNumber > MAX_DOCUMENT_NUMBER ? "Ya no tiene números" : `Próximo número: ${row.nextNumber}`}
              </span>
            </Row>
          ))}
        </Rows>
      </div>
    </Section>
  );
}

function Rows({ title, add, children }: { title: string; add: ReactNode; children: ReactNode[] }) {
  return (
    <div>
      <div className="mb-2 flex min-h-9 items-center justify-between gap-3">
        <h3 className="font-medium">{title}</h3>
        {add}
      </div>
      {children.length > 0 ? (
        <ul aria-label={title} className="divide-y rounded-lg border">
          {children}
        </ul>
      ) : (
        <p className="text-muted-foreground text-sm">Todavía no hay ninguna.</p>
      )}
    </div>
  );
}

function Row({ inactive, actions, children }: { inactive: string | null; actions: ReactNode; children: ReactNode }) {
  return (
    <li className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm">
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {children}
        {inactive ? <Badge variant="outline">{inactive}</Badge> : null}
      </span>
      {actions ? <span className="flex flex-wrap gap-1">{actions}</span> : null}
    </li>
  );
}

/** Its name says which row it is for, since the same words repeat in all of them. */
function RowButton({ name, children, onClick }: { name: string; children: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="lg" aria-label={`${children} ${name}`} onClick={onClick}>
      {children}
    </Button>
  );
}
