"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type AdminRegister, formatLimaDateTime } from "@ticketya/shared";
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
import { localDb } from "@/lib/local-db";
import { EmptyState, ErrorState, Field, LoadingRows, PageHeader, Spinner } from "./common";
import { useRegisters } from "./queries";

export function RegistersSection() {
  const registers = useRegisters();
  const stores = useQuery({
    queryKey: ["admin", "stores"],
    queryFn: () => parseResponse(adminApi.api.v1.admin.stores.$get()),
  });
  const device = useDeviceRegistration();
  const [creating, setCreating] = useState(false);
  const [confirming, setConfirming] = useState<AdminRegister | null>(null);

  return (
    <>
      <PageHeader
        title="Cajas"
        description="Cada caja emite notas con su propia serie. Activa un dispositivo para que pueda vender."
        actions={
          <Button onClick={() => setCreating(true)} disabled={!stores.data || stores.data.stores.length === 0}>
            Nueva caja
          </Button>
        }
      />

      {stores.data && stores.data.stores.length > 0 ? (
        <p className="mb-4 text-muted-foreground text-sm">
          {stores.data.stores.length === 1 ? "Tienda" : "Tiendas"}: {stores.data.stores.map((s) => s.name).join(", ")}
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
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {register.hasDevice ? (
                          <Badge variant="secondary">Activada</Badge>
                        ) : (
                          <Badge variant="outline">Sin dispositivo</Badge>
                        )}
                        {isThisDevice ? <Badge>Este dispositivo</Badge> : null}
                        {register.active ? null : <Badge variant="destructive">Inactiva</Badge>}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!register.active}
                        onClick={() => setConfirming(register)}
                      >
                        Activar este dispositivo
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : null}

      <CreateRegisterDialog open={creating} onClose={() => setCreating(false)} stores={stores.data?.stores ?? []} />
      <ActivateDialog register={confirming} onClose={() => setConfirming(null)} />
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
  const selectedStore = storeId || stores[0]?.id || "";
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

function ActivateDialog({ register, onClose }: { register: AdminRegister | null; onClose: () => void }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  // Unsent notes and cash movements of another register stay on this browser until that register is activated here again.
  const otherRegisterPending = useLiveQuery(async () => {
    const ofOtherRegister = (record: { registerId: string }) => record.registerId !== register?.id;
    const [notes, movements] = await Promise.all([
      localDb.saleNotes.where("syncStatus").equals("pending").filter(ofOtherRegister).count(),
      localDb.cashMovements.where("syncStatus").equals("pending").filter(ofOtherRegister).count(),
    ]);
    return { notes, movements };
  }, [register?.id]) ?? { notes: 0, movements: 0 };
  const countOf = (count: number, one: string, many: string) =>
    count === 0 ? null : count === 1 ? `1 ${one}` : `${count} ${many}`;
  const otherRegisterUnsent = [
    countOf(otherRegisterPending.notes, "nota", "notas"),
    countOf(otherRegisterPending.movements, "movimiento de caja", "movimientos de caja"),
  ]
    .filter(Boolean)
    .join(" y ");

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
            {register?.hasDevice
              ? " La caja ya tenía un dispositivo: dejará de funcionar y deberás volver a activarlo."
              : ""}
          </DialogDescription>
        </DialogHeader>
        {otherRegisterUnsent ? (
          <p role="alert" className="rounded-lg bg-warning/15 p-3 text-sm text-warning">
            Este navegador tiene {otherRegisterUnsent} sin enviar de otra caja. No se perderán: se enviarán cuando
            vuelvas a activar esa caja en este navegador.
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
