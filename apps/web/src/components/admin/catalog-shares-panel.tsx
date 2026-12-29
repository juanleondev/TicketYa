"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type CatalogShare, formatLimaDateTime } from "@ticketya/shared";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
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
import { adminApi, apiErrorMessage, parseResponse } from "@/lib/api";
import { EmptyState, ErrorState, Field, LoadingRows, Spinner } from "./common";

const QUERY_KEY = ["admin", "catalog-shares"];
const api = () => adminApi.api.v1.admin["catalog-shares"];
const WHAT_IS_SHARED = "nombre, marca, precio de venta y stock de tus productos";

/** Businesses that see each other's products in the register. */
export function CatalogSharesPanel() {
  const queryClient = useQueryClient();
  const [inviting, setInviting] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [ending, setEnding] = useState<CatalogShare | null>(null);
  const shares = useQuery({ queryKey: QUERY_KEY, queryFn: () => parseResponse(api().$get()) });

  const revoke = useMutation({
    mutationFn: (id: string) => parseResponse(api()[":id"].$delete({ param: { id } })),
    onSuccess: (data) => {
      queryClient.setQueryData(QUERY_KEY, data);
      setEnding(null);
      toast.success("Dejaron de compartir sus catálogos.");
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo quitar el enlace.")),
  });

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-muted-foreground text-sm">
          Al abrir un producto en la caja, verás si un negocio enlazado tiene el mismo o uno parecido. Ese negocio verá{" "}
          {WHAT_IS_SHARED}. Nunca se comparten costos ni ventas.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setInviting(true)}>Invitar a un negocio</Button>
          <Button variant="outline" onClick={() => setAccepting(true)}>
            Tengo un código
          </Button>
        </div>
      </div>

      {shares.isPending ? <LoadingRows rows={2} /> : null}
      {shares.isError ? <ErrorState error={shares.error} onRetry={() => shares.refetch()} /> : null}
      {shares.data?.shares.length === 0 ? (
        <EmptyState title="Aún no compartes con nadie" description="Invita a otro negocio que use TicketYa." />
      ) : null}
      {shares.data?.shares.map((share) => (
        <Card key={share.id}>
          <CardHeader>
            <CardTitle>{share.businessName}</CardTitle>
            <CardDescription>Comparten desde {formatLimaDateTime(share.acceptedAt)}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" onClick={() => setEnding(share)}>
              Dejar de compartir
            </Button>
          </CardContent>
        </Card>
      ))}

      {inviting ? (
        <InviteDialog
          onClose={() => {
            setInviting(false);
            // The other owner may have accepted meanwhile.
            queryClient.invalidateQueries({ queryKey: QUERY_KEY });
          }}
        />
      ) : null}
      {accepting ? <AcceptDialog onClose={() => setAccepting(false)} /> : null}
      <Dialog open={ending !== null} onOpenChange={(open) => (open ? undefined : setEnding(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>¿Dejar de compartir con {ending?.businessName}?</DialogTitle>
            <DialogDescription>
              Ninguno verá los productos del otro. Para volver a compartir necesitarán un código nuevo.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEnding(null)}>
              Cancelar
            </Button>
            <Button
              variant="destructive"
              disabled={revoke.isPending}
              onClick={() => (ending ? revoke.mutate(ending.id) : undefined)}
            >
              {revoke.isPending ? <Spinner /> : null}
              Dejar de compartir
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function InviteDialog({ onClose }: { onClose: () => void }) {
  const invite = useMutation({
    mutationFn: () => parseResponse(api().invites.$post()),
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo crear el código.")),
  });
  const code = invite.data?.code.replace(/(.{5})(?=.)/g, "$1-");

  async function copy() {
    try {
      await navigator.clipboard.writeText(code ?? "");
      toast.success("Código copiado.");
    } catch {
      toast.error("No se pudo copiar. Selecciónalo y cópialo manualmente.");
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invitar a un negocio</DialogTitle>
          <DialogDescription>
            {invite.data
              ? `Envíalo solo al dueño del otro negocio. Sirve una vez y vence el ${formatLimaDateTime(invite.data.expiresAt)}.`
              : `Quien acepte tu código verá ${WHAT_IS_SHARED}, y tú verás los suyos.`}
          </DialogDescription>
        </DialogHeader>
        {code ? (
          <Input
            readOnly
            value={code}
            aria-label="Código de invitación"
            className="h-14 text-center font-mono text-xl tracking-widest"
            onFocus={(event) => event.currentTarget.select()}
          />
        ) : null}
        <DialogFooter>
          {code ? (
            <>
              <Button variant="outline" onClick={() => void copy()}>
                Copiar
              </Button>
              <Button onClick={onClose}>Listo</Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>
                Cancelar
              </Button>
              <Button disabled={invite.isPending} onClick={() => invite.mutate()}>
                {invite.isPending ? <Spinner /> : null}
                Crear código
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Two steps, so the owner sees who is behind the code before sharing anything. */
function AcceptDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [code, setCode] = useState("");
  const lookup = useMutation({
    mutationFn: () => parseResponse(api().lookup.$post({ json: { code } })),
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo revisar el código.")),
  });
  const accept = useMutation({
    mutationFn: () => parseResponse(api().accept.$post({ json: { code } })),
    onSuccess: (data) => {
      queryClient.setQueryData(QUERY_KEY, data);
      toast.success(`Ahora compartes tu catálogo con ${lookup.data?.businessName}.`);
      onClose();
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo aceptar el código.")),
  });
  const business = lookup.data?.businessName;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (business) accept.mutate();
    else lookup.mutate();
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{business ? `¿Compartir con ${business}?` : "Tengo un código"}</DialogTitle>
          <DialogDescription>
            {business
              ? `${business} verá ${WHAT_IS_SHARED}, y tú verás los suyos. Puedes dejar de compartir cuando quieras.`
              : "Escribe el código que te envió el dueño del otro negocio."}
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={submit}>
          {business ? null : (
            <Field label="Código" htmlFor="share-code">
              <Input
                id="share-code"
                value={code}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                className="h-12 font-mono text-lg uppercase tracking-widest"
                onChange={(event) => setCode(event.target.value)}
              />
            </Field>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={code.trim() === "" || lookup.isPending || accept.isPending}>
              {lookup.isPending || accept.isPending ? <Spinner /> : null}
              {business ? "Compartir" : "Continuar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
