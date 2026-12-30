"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type AdminRegister, formatLimaDateTime, type RequestedDocument } from "@ticketya/shared";
import { useLiveQuery } from "dexie-react-hooks";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { adminApi, apiErrorMessage, parseResponse } from "@/lib/api";
import { saveDeviceRegistration, useDeviceRegistration } from "@/lib/device";

import { DOCUMENT_CHOICES, documentLabel } from "@/lib/pos/document";
import { describeUnsent, getUnsent } from "@/lib/pos/unsent";
import { EmptyState, ErrorState, Field, LoadingRows, PageHeader, Spinner } from "./common";
import { useErpDeliverySummary, useRegisters, useStores } from "./queries";

export function RegistersSection() {
  const registers = useRegisters();
  const stores = useStores();
  const activeStores = stores.data?.stores.filter((store) => store.active) ?? [];
  const device = useDeviceRegistration();
  const hasErp = useErpDeliverySummary().data?.enabled === true;
  const [creating, setCreating] = useState(false);
  const [confirming, setConfirming] = useState<AdminRegister | null>(null);
  const [toggling, setToggling] = useState<AdminRegister | null>(null);

  return (
    <>
      <PageHeader
        title="Cajas"
        description="Cada caja emite notas con su propia serie. Activa un dispositivo para que pueda vender."
        actions={
          <Button onClick={() => setCreating(true)} disabled={activeStores.length === 0}>
            Nueva caja
          </Button>
        }
      />

      {activeStores.length > 0 ? (
        <p className="mb-4 text-muted-foreground text-sm">
          {activeStores.length === 1 ? "Tienda" : "Tiendas"}: {activeStores.map((s) => s.name).join(", ")}
        </p>
      ) : null}

      {hasErp ? (
        <p className="mb-4 text-muted-foreground text-sm">
          "Empieza en" es el documento elegido al abrir el cobro. El vendedor puede cambiarlo en cada venta.
        </p>
      ) : null}
      {registers.isPending ? <LoadingRows /> : null}
      {registers.isError ? <ErrorState error={registers.error} onRetry={() => registers.refetch()} /> : null}
      {registers.data && registers.data.registers.length === 0 ? <EmptyState title="Aún no hay cajas" /> : null}
      {registers.data && registers.data.registers.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Caja</TableHead>
                <TableHead>Tienda</TableHead>
                <TableHead>Serie</TableHead>
                <TableHead className="text-right">Último número</TableHead>
                {hasErp ? <TableHead>Empieza en</TableHead> : null}
                <TableHead>Dispositivo</TableHead>
                <TableHead className="sr-only">Acciones</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {registers.data.registers.map((register) => {
                const isThisDevice = device?.registerId === register.id;
                return (
                  <TableRow key={register.id}>
                    <TableCell className="font-medium">
                      {register.name}
                      <div className="text-muted-foreground text-xs">
                        Creada {formatLimaDateTime(register.createdAt)}
                      </div>
                    </TableCell>
                    <TableCell>{register.storeName}</TableCell>
                    <TableCell className="font-mono">{register.series}</TableCell>
                    <TableCell className="text-right tabular-nums">{register.lastNumber}</TableCell>
                    {hasErp ? (
                      <TableCell>
                        <DefaultDocumentSelect register={register} />
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {!register.active ? null : register.hasDevice ? (
                          <Badge variant="secondary">Activada</Badge>
                        ) : (
                          <Badge variant="outline">Sin dispositivo</Badge>
                        )}
                        {isThisDevice ? <Badge>Este dispositivo</Badge> : null}
                        {register.active ? null : <Badge variant="destructive">Inactiva</Badge>}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap justify-end gap-2">
                        {register.active ? (
                          <Button size="sm" variant="outline" onClick={() => setConfirming(register)}>
                            Activar este dispositivo
                          </Button>
                        ) : null}
                        <Button size="sm" variant="ghost" onClick={() => setToggling(register)}>
                          {register.active ? "Desactivar" : "Reactivar"}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : null}

      <CreateRegisterDialog open={creating} onClose={() => setCreating(false)} stores={activeStores} />
      <ActivateDialog register={confirming} onClose={() => setConfirming(null)} />
      {toggling ? <ToggleRegisterDialog register={toggling} onClose={() => setToggling(null)} /> : null}
    </>
  );
}

function CreateRegisterDialog({
  open,
  onClose,
  stores,
}: {
  open: boolean;
  onClose: () => void;
  stores: { id: string; name: string }[];
}) {
  const queryClient = useQueryClient();
  const [storeId, setStoreId] = useState("");
  const [name, setName] = useState("");
  const [series, setSeries] = useState("");
  const [error, setError] = useState<string | null>(null);
  // The chosen store may have been deactivated since.
  const selectedStore = stores.find((s) => s.id === storeId)?.id ?? stores[0]?.id ?? "";
  const seriesValid = /^[A-Z0-9]{2,8}$/.test(series.trim().toUpperCase());

  const create = useMutation({
    mutationFn: () =>
      parseResponse(
        adminApi.api.v1.admin.registers.$post({
          json: { storeId: selectedStore, name: name.trim(), series: series.trim().toUpperCase() },
        }),
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "registers"] });
      toast.success("Caja creada.");
      setName("");
      setSeries("");
      setError(null);
      onClose();
    },
    onError: (e) => setError(apiErrorMessage(e, "No se pudo crear la caja.")),
  });

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Nueva caja</DialogTitle>
          <DialogDescription>La serie identifica las notas de esta caja, por ejemplo NV02.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (seriesValid && name.trim() && selectedStore) create.mutate();
          }}
        >
          <Field label="Tienda" htmlFor="reg-store">
            <NativeSelect
              id="reg-store"
              className="w-full"
              value={selectedStore}
              onChange={(e) => setStoreId(e.target.value)}
            >
              {stores.map((s) => (
                <NativeSelectOption key={s.id} value={s.id}>
                  {s.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {stores.length > 1 ? (
              <p className="text-muted-foreground text-xs">
                No se puede cambiar después: para otra tienda, crea otra caja.
              </p>
            ) : null}
          </Field>
          <Field label="Nombre" htmlFor="reg-name">
            <Input id="reg-name" value={name} onChange={(e) => setName(e.target.value)} className="h-10" />
          </Field>
          <Field label="Serie" htmlFor="reg-series" hint="2 a 8 letras mayúsculas o números. No se puede repetir.">
            <Input
              id="reg-series"
              value={series}
              maxLength={8}
              onChange={(e) => setSeries(e.target.value.toUpperCase())}
              className="h-10 font-mono"
              aria-invalid={series.length > 0 && !seriesValid}
            />
          </Field>
          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!seriesValid || !name.trim() || !selectedStore || create.isPending}>
              {create.isPending ? <Spinner /> : null}
              Crear caja
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Document a sale starts with at this register. It gets there with its next sync. */
function DefaultDocumentSelect({ register }: { register: AdminRegister }) {
  const queryClient = useQueryClient();
  const update = useMutation({
    mutationFn: (defaultDocument: RequestedDocument | null) =>
      parseResponse(
        adminApi.api.v1.admin.registers[":id"].$patch({ param: { id: register.id }, json: { defaultDocument } }),
      ),
    onSuccess: ({ register: { name, defaultDocument } }) =>
      toast.success(`${name} empezará en: ${documentLabel(defaultDocument ?? "none")}.`),
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo cambiar la caja.")),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["admin", "registers"] }),
  });
  const value = update.isPending ? update.variables : register.defaultDocument;
  return (
    <NativeSelect
      className="min-w-44"
      aria-label={`Documento con que empieza ${register.name}`}
      value={value ?? "none"}
      disabled={update.isPending}
      onChange={(event) => {
        const next = event.target.value;
        update.mutate(next === "none" ? null : (next as RequestedDocument));
      }}
    >
      {DOCUMENT_CHOICES.map((choice) => (
        <NativeSelectOption key={choice.value} value={choice.value}>
          {choice.label}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

/** Deactivates or reactivates a register. */
function ToggleRegisterDialog({ register, onClose }: { register: AdminRegister; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toggle = useMutation({
    mutationFn: (target: AdminRegister) =>
      parseResponse(
        adminApi.api.v1.admin.registers[":id"].$patch({ param: { id: target.id }, json: { active: !target.active } }),
      ),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["admin", "registers"] });
      toast.success(`${data.register.name} quedó ${data.register.active ? "activa" : "desactivada"}.`);
      onClose();
    },
  });

  const verb = register.active ? "Desactivar" : "Reactivar";
  return (
    <Dialog open onOpenChange={(open) => (open || toggle.isPending ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {verb} {register.name} ({register.series})
          </DialogTitle>
          <DialogDescription>
            {register.active
              ? "Su equipo dejará de vender. Si le quedan ventas sin enviar, las enviará cuando tenga conexión. Puedes reactivarla cuando quieras."
              : "El equipo que ya tenía podrá vender de nuevo, sin activarlo otra vez."}
          </DialogDescription>
        </DialogHeader>
        {toggle.isError ? (
          <p role="alert" className="rounded-lg bg-destructive/10 p-2 text-destructive text-sm">
            {apiErrorMessage(toggle.error, "No se pudo cambiar la caja.")}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={toggle.isPending}>
            Cancelar
          </Button>
          <Button
            variant={register.active ? "destructive" : "default"}
            disabled={toggle.isPending}
            onClick={() => toggle.mutate(register)}
          >
            {toggle.isPending ? <Spinner /> : null}
            {verb} caja
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ActivateDialog({ register, onClose }: { register: AdminRegister | null; onClose: () => void }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  // What another register has not sent stays on this browser until that register is activated here again.
  const otherRegister = useLiveQuery(() => getUnsent((record) => record.registerId !== register?.id), [register?.id]);
  const otherRegisterUnsent = otherRegister ? describeUnsent(otherRegister) : "";

  const activate = useMutation({
    mutationFn: async (target: AdminRegister) => {
      const data = await parseResponse(
        adminApi.api.v1.admin.registers[":id"].activate.$post({ param: { id: target.id } }),
      );
      await saveDeviceRegistration({
        token: data.deviceToken,
        registerId: data.register.id,
        storeId: data.register.storeId,
        series: data.register.series,
        lastNumber: data.register.lastNumber,
      });
      return data;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["admin", "registers"] });
      toast.success(`Dispositivo activado para ${data.register.name}.`);
      router.push("/pos");
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo activar el dispositivo.")),
  });

  return (
    <Dialog open={register !== null} onOpenChange={(open) => (open || activate.isPending ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Activar este dispositivo</DialogTitle>
          <DialogDescription>
            Este navegador quedará vinculado a {register?.name} (serie {register?.series}) y abrirá la caja.
          </DialogDescription>
        </DialogHeader>
        {register?.hasDevice ? (
          <div role="alert" className="grid gap-1 rounded-lg bg-warning/15 p-3 text-sm text-warning">
            <p className="font-medium">
              La caja ya tiene un equipo activado, que no podrá enviar nada más.{" "}
              {register.lastSyncAt
                ? `La última vez que lo había enviado todo fue el ${formatLimaDateTime(register.lastSyncAt)}.`
                : "No se sabe si ya envió todas sus ventas."}
            </p>
            <p>
              Antes de seguir, revisa en ese equipo que no queden ventas pendientes y deja de vender en él. Las que
              queden seguirán guardadas allí y repetirán números con las de este equipo: llegarán a Ventas por revisar
              cuando vuelvas a activar la caja en ese equipo.
            </p>
          </div>
        ) : null}
        {otherRegisterUnsent ? (
          <p role="alert" className="rounded-lg bg-warning/15 p-3 text-sm text-warning">
            Este navegador tiene {otherRegisterUnsent} sin enviar de otra caja. Siguen guardados aquí: se enviarán
            cuando vuelvas a activar esa caja en este navegador.
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={activate.isPending}>
            Cancelar
          </Button>
          <Button disabled={activate.isPending} onClick={() => register && activate.mutate(register)}>
            {activate.isPending ? <Spinner /> : null}
            Activar y abrir caja
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
