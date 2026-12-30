"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type AdminConnector, formatLimaDateTime, type SyncRun } from "@ticketya/shared";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { adminApi, apiErrorMessage, parseResponse } from "@/lib/api";
import { CatalogSharesPanel } from "./catalog-shares-panel";
import { EmptyState, ErrorState, Field, LoadingRows, PageHeader, Spinner } from "./common";
import { ProductSearch } from "./product-search";
import { SusiiDialog } from "./susii-dialog";

const RUN_STATUS = {
  running: { label: "En curso", variant: "outline" },
  succeeded: { label: "Correcta", variant: "secondary" },
  failed: { label: "Con error", variant: "destructive" },
} as const;

function RunBadge({ status }: { status: SyncRun["status"] }) {
  const { label, variant } = RUN_STATUS[status];
  return <Badge variant={variant}>{label}</Badge>;
}

const CONNECTOR_TYPE: Record<AdminConnector["type"], string> = {
  rest_api: "API de catálogo",
  sqlserver_agent: "Agente SQL Server",
};

/** `provider` of the connector that brings the products of the ERP. */
const ERP = "erp";

export function CatalogSection() {
  return (
    <>
      <PageHeader title="Catálogo" description="Conectores que traen tus productos y búsqueda en el catálogo." />
      <Tabs defaultValue="connectors">
        <TabsList>
          <TabsTrigger value="connectors">Conectores</TabsTrigger>
          <TabsTrigger value="products">Productos</TabsTrigger>
          <TabsTrigger value="shares">Otros negocios</TabsTrigger>
        </TabsList>
        <TabsContent value="connectors" className="pt-4">
          <ConnectorsPanel />
        </TabsContent>
        <TabsContent value="products" className="pt-4">
          <ProductSearch />
        </TabsContent>
        <TabsContent value="shares" className="pt-4">
          <CatalogSharesPanel />
        </TabsContent>
      </Tabs>
    </>
  );
}

function ConnectorsPanel() {
  const queryClient = useQueryClient();
  const [runsFor, setRunsFor] = useState<AdminConnector | null>(null);
  const [creating, setCreating] = useState(false);
  const [agentToken, setAgentToken] = useState<string | null>(null);
  const [susiiOpen, setSusiiOpen] = useState(false);
  const [erpOpen, setErpOpen] = useState(false);
  const [resuming, setResuming] = useState<AdminConnector | null>(null);

  const connectors = useQuery({
    queryKey: ["admin", "connectors"],
    queryFn: () => parseResponse(adminApi.api.v1.admin.connectors.$get()),
    // Keep polling while a sync is being processed by the queue.
    refetchInterval: (query) =>
      query.state.data?.connectors.some((c) => c.lastRun?.status === "running") ? 3000 : false,
  });

  const sync = useMutation({
    mutationFn: (id: string) => parseResponse(adminApi.api.v1.admin.connectors[":id"].sync.$post({ param: { id } })),
    onSuccess: () => {
      toast.success("Sincronización iniciada.");
      queryClient.invalidateQueries({ queryKey: ["admin", "connectors"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "runs"] });
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo iniciar la sincronización.")),
  });

  const susii = connectors.data?.connectors.find((connector) => connector.provider === "susii");
  const usesErp = connectors.data?.connectors.some(({ provider, status }) => provider === ERP && status === "active");

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap justify-end gap-2">
        {connectors.data?.erpAvailable && !usesErp ? (
          <Button onClick={() => setErpOpen(true)}>Usar el catálogo del ERP</Button>
        ) : null}
        {connectors.data && !susii ? (
          <Button variant={connectors.data.erpAvailable ? "outline" : "default"} onClick={() => setSusiiOpen(true)}>
            Conectar Susii
          </Button>
        ) : null}
        {usesErp ? null : (
          <Button variant="outline" onClick={() => setCreating(true)}>
            Agregar agente SQL Server
          </Button>
        )}
      </div>

      {connectors.isPending ? <LoadingRows rows={2} /> : null}
      {connectors.isError ? <ErrorState error={connectors.error} onRetry={() => connectors.refetch()} /> : null}
      {connectors.data && connectors.data.connectors.length === 0 ? (
        <EmptyState title="Aún no hay conectores" description="Agrega un agente para traer tu catálogo." />
      ) : null}

      {connectors.data?.connectors.map((connector) => {
        const running = connector.lastRun?.status === "running";
        const canSync = connector.type === "rest_api";
        return (
          <Card key={connector.id}>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2">
                {connector.name}
                <Badge variant="outline">{CONNECTOR_TYPE[connector.type]}</Badge>
                {connector.status !== "active" ? (
                  <Badge variant="destructive">{connector.status === "paused" ? "Pausado" : "Con error"}</Badge>
                ) : null}
              </CardTitle>
              <CardDescription>
                {connector.provider && !connector.live && connector.provider !== ERP
                  ? `Proveedor: ${connector.provider}. `
                  : ""}
                {connector.lastSyncAt
                  ? `Última sincronización: ${formatLimaDateTime(connector.lastSyncAt)}`
                  : "Sin sincronizar todavía"}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              {connector.provider === ERP && connector.status === "active" ? (
                <p className="text-sm">
                  Los productos y los precios de venta vienen del ERP. Lo que cambies ahí llega a las cajas en unos 10
                  minutos.
                </p>
              ) : null}
              {connector.live && connector.status !== "paused" ? (
                <p className="text-sm">
                  Las cajas buscan en esta copia y confirman precio y stock en {connector.name} al abrir un producto. Si
                  no responde en {(connector.live.timeoutMs / 1000).toLocaleString("es-PE")} s, usan el precio guardado.
                </p>
              ) : null}
              {connector.lastRun ? (
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  <RunBadge status={connector.lastRun.status} />
                  <span>
                    {connector.lastRun.received} recibidos · {connector.lastRun.upserted} actualizados ·{" "}
                    {connector.lastRun.deleted} eliminados
                  </span>
                  {connector.lastRun.error ? <span className="text-destructive">{connector.lastRun.error}</span> : null}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {canSync ? (
                  <Button
                    disabled={running || sync.isPending || connector.status === "paused"}
                    onClick={() => sync.mutate(connector.id)}
                  >
                    {running || (sync.isPending && sync.variables === connector.id) ? <Spinner /> : null}
                    {running ? "Sincronizando…" : "Sincronizar ahora"}
                  </Button>
                ) : connector.status === "paused" ? (
                  <Button onClick={() => setResuming(connector)}>Volver a usar</Button>
                ) : (
                  <p className="self-center text-muted-foreground text-sm">
                    El agente envía los cambios por su cuenta.
                  </p>
                )}
                <Button variant="outline" onClick={() => setRunsFor(connector)}>
                  Ver ejecuciones
                </Button>
                {connector.live ? (
                  <Button variant="outline" onClick={() => setSusiiOpen(true)}>
                    Configurar
                  </Button>
                ) : null}
              </div>
            </CardContent>
          </Card>
        );
      })}

      {susiiOpen ? (
        <SusiiDialog connector={susii ?? null} replacesErp={usesErp === true} onClose={() => setSusiiOpen(false)} />
      ) : null}
      {erpOpen ? <ErpDialog onClose={() => setErpOpen(false)} /> : null}
      {resuming ? (
        <ResumeAgentDialog
          agent={resuming}
          replaced={(connectors.data?.connectors ?? []).filter((c) => c.type === "rest_api" && c.status === "active")}
          onClose={() => setResuming(null)}
        />
      ) : null}
      <RunsDialog connector={runsFor} onClose={() => setRunsFor(null)} />
      <CreateAgentDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(token) => {
          setCreating(false);
          setAgentToken(token);
        }}
      />
      <Dialog open={agentToken !== null} onOpenChange={(open) => (open ? undefined : setAgentToken(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Token del agente</DialogTitle>
            <DialogDescription>Cópialo ahora: por seguridad no se volverá a mostrar.</DialogDescription>
          </DialogHeader>
          <Input
            readOnly
            value={agentToken ?? ""}
            aria-label="Token del agente"
            className="h-10 font-mono"
            onFocus={(e) => e.currentTarget.select()}
          />
          <DialogFooter>
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(agentToken ?? "");
                  toast.success("Token copiado.");
                } catch {
                  toast.error("No se pudo copiar. Selecciónalo y cópialo manualmente.");
                }
              }}
            >
              Copiar
            </Button>
            <Button onClick={() => setAgentToken(null)}>Listo</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ErpDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const connect = useMutation({
    mutationFn: () => parseResponse(adminApi.api.v1.admin.connectors.erp.$put()),
    onSuccess: () => {
      toast.success("Listo. Estamos copiando los productos del ERP.");
      onClose();
    },
    // After an error too: the attempt stays in the list with its reason.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "connectors"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "runs"] });
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open || connect.isPending ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Usar el catálogo del ERP</DialogTitle>
          <DialogDescription>
            Las cajas venderán los productos del ERP, con su precio de venta. Los productos que tienes ahora dejarán de
            aparecer en las cajas. Tus notas de venta anteriores no cambian.
          </DialogDescription>
        </DialogHeader>
        {connect.isError ? (
          <p role="alert" className="text-destructive text-sm">
            {apiErrorMessage(connect.error, "No se pudo usar el catálogo del ERP.")}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" disabled={connect.isPending} onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={connect.isPending} onClick={() => connect.mutate()}>
            {connect.isPending ? <Spinner /> : null}
            {connect.isPending ? "Copiando productos…" : "Usar el ERP"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ResumeAgentDialog({
  agent,
  replaced,
  onClose,
}: {
  agent: AdminConnector;
  /** The sources that will stop. */
  replaced: AdminConnector[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const resume = useMutation({
    mutationFn: () => parseResponse(adminApi.api.v1.admin.connectors[":id"].resume.$post({ param: { id: agent.id } })),
    onSuccess: () => {
      toast.success(`Listo. Volviste a usar ${agent.name}.`);
      onClose();
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "connectors"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "runs"] });
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open || resume.isPending ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Volver a usar {agent.name}</DialogTitle>
          <DialogDescription>
            {agent.lastSyncAt
              ? `Las cajas venderán los productos que envió el agente, con sus precios del ${formatLimaDateTime(agent.lastSyncAt)}. Lo que cambió después llegará cuando el agente se conecte.`
              : "Este agente todavía no ha enviado productos. Las cajas los tendrán cuando termine su primera copia."}
          </DialogDescription>
        </DialogHeader>
        <ul className="grid list-disc gap-1 pl-5 text-sm">
          {replaced.map(({ id, name, provider }) => (
            <li key={id}>
              Los productos {provider === ERP ? "del ERP" : `de ${name}`} dejarán de aparecer en las cajas
              {agent.lastSyncAt ? "" : " en ese momento"}.
              {provider === ERP
                ? " En el ERP no se borra nada, pero lo que vendan las cajas ya no descontará su stock."
                : null}
            </li>
          ))}
          <li>Revisa que el agente esté encendido en la computadora de la tienda.</li>
        </ul>
        {resume.isError ? (
          <p role="alert" className="text-destructive text-sm">
            {apiErrorMessage(resume.error, "No se pudo volver a usar el agente.")}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" disabled={resume.isPending} onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={resume.isPending} onClick={() => resume.mutate()}>
            {resume.isPending ? <Spinner /> : null}
            Volver a usar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RunsDialog({ connector, onClose }: { connector: AdminConnector | null; onClose: () => void }) {
  const runs = useQuery({
    queryKey: ["admin", "runs", connector?.id],
    queryFn: () =>
      parseResponse(
        adminApi.api.v1.admin.connectors[":id"].runs.$get({
          param: { id: connector?.id ?? "" },
          query: { limit: "20" },
        }),
      ),
    enabled: connector !== null,
    refetchInterval: (query) => (query.state.data?.runs.some((r) => r.status === "running") ? 3000 : false),
  });

  return (
    <Dialog open={connector !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Ejecuciones de {connector?.name}</DialogTitle>
          <DialogDescription>Las 20 sincronizaciones más recientes.</DialogDescription>
        </DialogHeader>
        {runs.isPending ? <LoadingRows rows={3} /> : null}
        {runs.isError ? <ErrorState error={runs.error} onRetry={() => runs.refetch()} /> : null}
        {runs.data && runs.data.runs.length === 0 ? <EmptyState title="Sin ejecuciones" /> : null}
        {runs.data && runs.data.runs.length > 0 ? (
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Inicio</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead className="text-right">Recibidos</TableHead>
                  <TableHead className="text-right">Actualizados</TableHead>
                  <TableHead className="text-right">Eliminados</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {runs.data.runs.map((run) => (
                  <TableRow key={run.id}>
                    <TableCell>{formatLimaDateTime(run.startedAt)}</TableCell>
                    <TableCell className="whitespace-normal">
                      <RunBadge status={run.status} />
                      {run.error ? <span className="ml-2 text-destructive text-xs">{run.error}</span> : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{run.received}</TableCell>
                    <TableCell className="text-right tabular-nums">{run.upserted}</TableCell>
                    <TableCell className="text-right tabular-nums">{run.deleted}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function CreateAgentDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (token: string) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");

  const create = useMutation({
    mutationFn: () =>
      parseResponse(adminApi.api.v1.admin.connectors.$post({ json: { type: "sqlserver_agent", name: name.trim() } })),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["admin", "connectors"] });
      toast.success("Conector creado.");
      setName("");
      if (data.agentToken) onCreated(data.agentToken);
      else onClose();
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo crear el conector.")),
  });

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Agregar agente SQL Server</DialogTitle>
          <DialogDescription>
            El agente se instala junto a tu base de datos y envía los productos a TicketYa.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <Field label="Nombre" htmlFor="agent-name">
            <Input id="agent-name" value={name} onChange={(e) => setName(e.target.value)} className="h-10" />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              {create.isPending ? <Spinner /> : null}
              Crear conector
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
