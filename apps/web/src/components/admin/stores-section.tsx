"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AdminStore, UpdateStoreRequest } from "@ticketya/shared";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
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
import { adminApi, apiErrorMessage, parseResponse } from "@/lib/api";
import { ErrorState, Field, LoadingRows, PageHeader, Spinner } from "./common";
import { useRegisters, useStores } from "./queries";

/** Other screens show store names too, so refresh everything that may hold one. */
function useRefreshStores() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ["admin"] });
}

const patchStore = (id: string, json: UpdateStoreRequest) =>
  parseResponse(adminApi.api.v1.admin.stores[":id"].$patch({ param: { id }, json }));

export function StoresSection() {
  const stores = useStores();
  const registers = useRegisters();
  const refresh = useRefreshStores();
  const [editing, setEditing] = useState<AdminStore | "new" | null>(null);
  const [deactivating, setDeactivating] = useState<AdminStore | null>(null);

  const reactivate = useMutation({
    mutationFn: (store: AdminStore) => patchStore(store.id, { active: true }),
    onSuccess: ({ store }) => {
      refresh();
      toast.success(`${store.name} está activa de nuevo.`);
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo reactivar la tienda.")),
  });

  // A business with one store has nothing to deactivate.
  const canDeactivate = (stores.data?.stores.filter((s) => s.active).length ?? 0) > 1;
  const activeRegisters = (storeId: string) =>
    registers.data?.registers.filter((r) => r.storeId === storeId && r.active).length ?? 0;

  return (
    <>
      <PageHeader
        title="Tiendas"
        description="Tus locales. El ticket de cada caja lleva la dirección y el teléfono de su tienda."
        actions={<Button onClick={() => setEditing("new")}>Nueva tienda</Button>}
      />

      {stores.isPending ? <LoadingRows /> : null}
      {stores.isError ? <ErrorState error={stores.error} onRetry={() => stores.refetch()} /> : null}
      {stores.data ? (
        <div className="overflow-x-auto rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Tienda</TableHead>
                <TableHead>Dirección</TableHead>
                <TableHead>Teléfono</TableHead>
                <TableHead className="text-right">Cajas activas</TableHead>
                <TableHead className="sr-only">Acciones</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {stores.data.stores.map((store) => (
                <TableRow key={store.id}>
                  <TableCell className="whitespace-normal font-medium">
                    {store.name}
                    {store.active ? null : (
                      <Badge variant="outline" className="ml-2">
                        Desactivada
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {store.address ?? <span className="text-muted-foreground">La del negocio</span>}
                  </TableCell>
                  <TableCell>{store.phone ?? <span className="text-muted-foreground">El del negocio</span>}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {registers.data ? activeRegisters(store.id) : "—"}
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="outline" onClick={() => setEditing(store)}>
                        Editar
                      </Button>
                      {store.active ? (
                        canDeactivate && (
                          <Button size="sm" variant="ghost" onClick={() => setDeactivating(store)}>
                            Desactivar
                          </Button>
                        )
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={reactivate.isPending}
                          onClick={() => reactivate.mutate(store)}
                        >
                          Reactivar
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}

      {editing ? (
        <StoreDialog
          key={editing === "new" ? "new" : editing.id}
          store={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <DeactivateStoreDialog store={deactivating} onClose={() => setDeactivating(null)} />
    </>
  );
}

function StoreDialog({ store, onClose }: { store: AdminStore | null; onClose: () => void }) {
  const refresh = useRefreshStores();
  const [name, setName] = useState(store?.name ?? "");
  const [address, setAddress] = useState(store?.address ?? "");
  const [phone, setPhone] = useState(store?.phone ?? "");

  const save = useMutation({
    mutationFn: () => {
      const json = { name: name.trim(), address, phone };
      return store ? patchStore(store.id, json) : parseResponse(adminApi.api.v1.admin.stores.$post({ json }));
    },
    onSuccess: () => {
      refresh();
      toast.success(store ? "Tienda guardada." : "Tienda creada. Ahora agrega sus cajas en Cajas.");
      onClose();
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim()) save.mutate();
  }

  return (
    <Dialog open onOpenChange={(open) => (open || save.isPending ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{store ? "Editar tienda" : "Nueva tienda"}</DialogTitle>
          <DialogDescription>
            Si dejas vacía la dirección o el teléfono, el ticket usa los del negocio (Ajustes).
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={submit}>
          <Field label="Nombre" htmlFor="store-name">
            <Input
              id="store-name"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="h-10"
            />
          </Field>
          <Field label="Dirección (opcional)" htmlFor="store-address">
            <Input
              id="store-address"
              maxLength={300}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="h-10"
            />
          </Field>
          <Field label="Teléfono (opcional)" htmlFor="store-phone">
            <Input
              id="store-phone"
              type="tel"
              maxLength={40}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="h-10"
            />
          </Field>
          {save.isError ? (
            <p role="alert" className="text-destructive text-sm">
              {apiErrorMessage(save.error, "No se pudo guardar la tienda.")}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!name.trim() || save.isPending}>
              {save.isPending ? <Spinner /> : null}
              {store ? "Guardar cambios" : "Crear tienda"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeactivateStoreDialog({ store, onClose }: { store: AdminStore | null; onClose: () => void }) {
  const refresh = useRefreshStores();
  const deactivate = useMutation({
    mutationFn: (id: string) => patchStore(id, { active: false }),
    onSuccess: (data) => {
      refresh();
      toast.success(`${data.store.name} quedó desactivada.`);
      close();
    },
  });

  function close() {
    deactivate.reset();
    onClose();
  }

  return (
    <Dialog open={store !== null} onOpenChange={(open) => (open || deactivate.isPending ? undefined : close())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Desactivar {store?.name}</DialogTitle>
          <DialogDescription>
            No podrás crear cajas en esta tienda. Sus notas y movimientos se conservan, y puedes reactivarla cuando
            quieras.
          </DialogDescription>
        </DialogHeader>
        {deactivate.isError ? (
          <p role="alert" className="rounded-lg bg-destructive/10 p-2 text-destructive text-sm">
            {apiErrorMessage(deactivate.error, "No se pudo desactivar la tienda.")}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={deactivate.isPending}>
            Cancelar
          </Button>
          {deactivate.isError ? (
            <Link href="/admin/registers" className={buttonVariants({ variant: "outline" })}>
              Ir a Cajas
            </Link>
          ) : null}
          <Button
            variant="destructive"
            disabled={deactivate.isPending}
            onClick={() => store && deactivate.mutate(store.id)}
          >
            {deactivate.isPending ? <Spinner /> : null}
            Desactivar tienda
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
