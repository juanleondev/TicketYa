"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type AdminSeller, pinSchema } from "@ticketya/shared";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { adminApi, apiErrorMessage, parseResponse } from "@/lib/api";
import { EmptyState, ErrorState, Field, LoadingRows, PageHeader, Spinner } from "./common";
import { useSellers } from "./queries";

const ROLE_LABEL: Record<string, string> = { owner: "Dueño", admin: "Administrador", member: "Vendedor" };

export function TeamSection() {
  const sellers = useSellers();
  const [adding, setAdding] = useState(false);
  const [pinFor, setPinFor] = useState<AdminSeller | null>(null);

  return (
    <>
      <PageHeader
        title="Equipo"
        description="Los vendedores ingresan a la caja con un PIN de 4 a 6 dígitos."
        actions={<Button onClick={() => setAdding(true)}>Agregar vendedor</Button>}
      />

      {sellers.isPending ? <LoadingRows /> : null}
      {sellers.isError ? <ErrorState error={sellers.error} onRetry={() => sellers.refetch()} /> : null}
      {sellers.data && sellers.data.sellers.length === 0 ? <EmptyState title="Aún no hay vendedores" /> : null}
      {sellers.data && sellers.data.sellers.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nombre</TableHead>
                <TableHead>Rol</TableHead>
                <TableHead>PIN</TableHead>
                <TableHead className="sr-only">Acciones</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sellers.data.sellers.map((seller) => (
                <TableRow key={seller.id}>
                  <TableCell className="font-medium">
                    {seller.name}
                    {seller.pinOnly ? null : <div className="text-muted-foreground text-xs">{seller.email}</div>}
                  </TableCell>
                  <TableCell>{ROLE_LABEL[seller.role] ?? seller.role}</TableCell>
                  <TableCell>
                    {seller.hasPin ? (
                      <Badge variant="secondary">Configurado</Badge>
                    ) : (
                      <Badge variant="outline">Sin PIN</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <Button size="sm" variant="outline" onClick={() => setPinFor(seller)}>
                      {seller.hasPin ? "Cambiar PIN" : "Definir PIN"}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}

      <AddSellerDialog open={adding} onClose={() => setAdding(false)} />
      <SetPinDialog seller={pinFor} onClose={() => setPinFor(null)} />
    </>
  );
}

function PinInput({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  return (
    <Input
      id={id}
      type="password"
      inputMode="numeric"
      autoComplete="off"
      maxLength={6}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))}
      className="h-10 font-mono tracking-widest"
    />
  );
}

function AddSellerDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const pinValid = pinSchema.safeParse(pin).success;
  // The dialog stays mounted: clear what was typed so it never carries over.
  const close = () => {
    setName("");
    setPin("");
    onClose();
  };

  const create = useMutation({
    mutationFn: () => parseResponse(adminApi.api.v1.admin.sellers.$post({ json: { name: name.trim(), pin } })),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "sellers"] });
      toast.success("Vendedor agregado.");
      close();
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo agregar al vendedor.")),
  });

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Agregar vendedor</DialogTitle>
          <DialogDescription>No necesita correo ni contraseña: solo usa su PIN en la caja.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && pinValid) create.mutate();
          }}
        >
          <Field label="Nombre" htmlFor="seller-name">
            <Input id="seller-name" value={name} onChange={(e) => setName(e.target.value)} className="h-10" />
          </Field>
          <Field label="PIN" htmlFor="seller-pin" hint="De 4 a 6 dígitos.">
            <PinInput id="seller-pin" value={pin} onChange={setPin} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!name.trim() || !pinValid || create.isPending}>
              {create.isPending ? <Spinner /> : null}
              Agregar
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SetPinDialog({ seller, onClose }: { seller: AdminSeller | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [pin, setPin] = useState("");
  const pinValid = pinSchema.safeParse(pin).success;
  // The dialog stays mounted: a PIN typed for one seller must never carry over to another.
  const close = () => {
    setPin("");
    onClose();
  };

  const save = useMutation({
    mutationFn: (userId: string) =>
      parseResponse(adminApi.api.v1.admin.sellers[":userId"].pin.$put({ param: { userId }, json: { pin } })),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "sellers"] });
      toast.success("PIN actualizado. Los dispositivos lo recibirán en su próxima sincronización.");
      close();
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo guardar el PIN.")),
  });

  return (
    <Dialog open={seller !== null} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>PIN de {seller?.name}</DialogTitle>
          <DialogDescription>Reemplaza el PIN actual. Debe tener de 4 a 6 dígitos.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (seller && pinValid) save.mutate(seller.id);
          }}
        >
          <Field label="Nuevo PIN" htmlFor="new-pin">
            <PinInput id="new-pin" value={pin} onChange={setPin} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!pinValid || save.isPending}>
              {save.isPending ? <Spinner /> : null}
              Guardar PIN
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
