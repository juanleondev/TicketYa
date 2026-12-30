"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type AdminSettings,
  LOGO_CONTENT_TYPES,
  LOGO_MAX_BYTES,
  type PaymentMethod,
  type PaymentMethodKind,
  type TicketWidth,
} from "@ticketya/shared";
import { type FormEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { adminApi, apiErrorMessage, parseResponse } from "@/lib/api";
import { ErrorState, Field, LoadingRows, PageHeader, Spinner } from "./common";

const KIND_LABEL: Record<PaymentMethodKind, string> = {
  cash: "Efectivo",
  wallet: "Billetera digital",
  card: "Tarjeta",
  transfer: "Transferencia",
  other: "Otro",
};

function useSettings() {
  return useQuery({
    queryKey: ["admin", "settings"],
    queryFn: () => parseResponse(adminApi.api.v1.admin.settings.$get()),
  });
}

export function SettingsSection() {
  const settings = useSettings();

  return (
    <>
      <PageHeader title="Ajustes" description="Datos del negocio, logo y ticket, y medios de pago." />
      {settings.isPending ? <LoadingRows rows={5} /> : null}
      {settings.isError ? <ErrorState error={settings.error} onRetry={() => settings.refetch()} /> : null}
      {settings.data ? (
        <div className="grid max-w-3xl gap-6">
          {/*
            Re-mount each form when the server copy of its own fields changes, so it shows the saved
            values; keying on other fields (e.g. the logo) would drop unsaved edits.
          */}
          <BusinessCard key={businessCardKey(settings.data.settings)} settings={settings.data.settings} />
          <LogoCard settings={settings.data.settings} />
          <TicketCard
            key={`t-${settings.data.settings.ticketWidth}-${settings.data.settings.ticketFooter}`}
            settings={settings.data.settings}
          />
          <PaymentMethodsCard />
        </div>
      ) : null}
    </>
  );
}

function useSaveSettings(successMessage: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (json: Parameters<typeof adminApi.api.v1.admin.settings.$patch>[0]["json"]) =>
      parseResponse(adminApi.api.v1.admin.settings.$patch({ json })),
    onSuccess: (data) => {
      queryClient.setQueryData(["admin", "settings"], data);
      queryClient.invalidateQueries({ queryKey: ["admin", "me"] });
      toast.success(successMessage);
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudieron guardar los cambios.")),
  });
}

function businessCardKey({ businessName, ruc, address, phone, email }: AdminSettings): string {
  return `b-${JSON.stringify([businessName, ruc, address, phone, email])}`;
}

function BusinessCard({ settings }: { settings: AdminSettings }) {
  const [businessName, setBusinessName] = useState(settings.businessName);
  const [ruc, setRuc] = useState(settings.ruc ?? "");
  const [address, setAddress] = useState(settings.address ?? "");
  const [phone, setPhone] = useState(settings.phone ?? "");
  const [email, setEmail] = useState(settings.email ?? "");
  const [error, setError] = useState<string | null>(null);
  const save = useSaveSettings("Datos del negocio guardados.");

  function submit(event: FormEvent) {
    event.preventDefault();
    if (ruc.trim() && !/^\d{11}$/.test(ruc.trim())) {
      setError("El RUC debe tener 11 dígitos.");
      return;
    }
    setError(null);
    save.mutate({ businessName: businessName.trim(), ruc, address, phone, email });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Datos del negocio</CardTitle>
        <CardDescription>
          Se imprimen en la cabecera de cada nota de venta. Si una tienda tiene su propia dirección o teléfono, se usan
          esos.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
          <div className="sm:col-span-2">
            <Field label="Nombre del negocio" htmlFor="s-name">
              <Input id="s-name" required value={businessName} onChange={(e) => setBusinessName(e.target.value)} />
            </Field>
          </div>
          <Field label="RUC" htmlFor="s-ruc">
            <Input id="s-ruc" inputMode="numeric" maxLength={11} value={ruc} onChange={(e) => setRuc(e.target.value)} />
          </Field>
          <Field label="Teléfono" htmlFor="s-phone">
            <Input id="s-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Dirección" htmlFor="s-address">
              <Input id="s-address" value={address} onChange={(e) => setAddress(e.target.value)} />
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field label="Correo de contacto" htmlFor="s-email">
              <Input id="s-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
          </div>
          {error ? (
            <p role="alert" className="text-destructive text-sm sm:col-span-2">
              {error}
            </p>
          ) : null}
          <div className="sm:col-span-2">
            <Button type="submit" disabled={!businessName.trim() || save.isPending}>
              {save.isPending ? <Spinner /> : null}
              Guardar datos
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function LogoCard({ settings }: { settings: AdminSettings }) {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  // The logo route is authenticated by the session cookie; the version busts the browser cache.
  const logoUrl = settings.hasLogo ? `/api/v1/files/logo?v=${settings.logoVersion ?? ""}` : null;

  const upload = useMutation({
    mutationFn: (file: File) => parseResponse(adminApi.api.v1.admin.settings.logo.$post({ form: { file } })),
    onSuccess: (data) => {
      queryClient.setQueryData(["admin", "settings"], data);
      toast.success("Logo actualizado.");
    },
    onError: (e) => toast.error(apiErrorMessage(e, "No se pudo subir el logo.")),
  });

  const remove = useMutation({
    mutationFn: () => parseResponse(adminApi.api.v1.admin.settings.logo.$delete()),
    onSuccess: (data) => {
      queryClient.setQueryData(["admin", "settings"], data);
      toast.success("Logo eliminado.");
    },
    onError: (e) => toast.error(apiErrorMessage(e, "No se pudo eliminar el logo.")),
  });

  function onFile(file: File | undefined) {
    setError(null);
    if (!file) return;
    if (!(LOGO_CONTENT_TYPES as readonly string[]).includes(file.type)) {
      setError("El logo debe ser una imagen PNG, JPEG o WebP.");
    } else if (file.size > LOGO_MAX_BYTES) {
      setError(`El logo no puede superar ${LOGO_MAX_BYTES / 1024} KB.`);
    } else {
      upload.mutate(file);
    }
    if (inputRef.current) inputRef.current.value = "";
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Logo</CardTitle>
        <CardDescription>
          PNG, JPEG o WebP de hasta 256 KB. Funciona mejor en blanco y negro, con fondo claro.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-4">
        {logoUrl ? (
          // biome-ignore lint/performance/noImgElement: user-uploaded logo served by the API, not a static asset
          <img
            src={logoUrl}
            alt="Logo del negocio"
            className="h-20 max-w-48 rounded-lg border bg-white object-contain p-1"
          />
        ) : (
          <p className="text-muted-foreground text-sm">Aún no subiste un logo.</p>
        )}
        <div className="grid gap-2">
          <input
            ref={inputRef}
            id="logo-file"
            type="file"
            accept={LOGO_CONTENT_TYPES.join(",")}
            className="sr-only"
            onChange={(e) => onFile(e.target.files?.[0])}
          />
          <div className="flex gap-2">
            <Button variant="outline" disabled={upload.isPending} onClick={() => inputRef.current?.click()}>
              {upload.isPending ? <Spinner /> : null}
              {settings.hasLogo ? "Cambiar logo" : "Subir logo"}
            </Button>
            {settings.hasLogo ? (
              <Button variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate()}>
                Quitar
              </Button>
            ) : null}
          </div>
          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function TicketCard({ settings }: { settings: AdminSettings }) {
  const [width, setWidth] = useState<TicketWidth>(settings.ticketWidth);
  const [footer, setFooter] = useState(settings.ticketFooter ?? "");
  const save = useSaveSettings("Ticket guardado.");

  return (
    <Card>
      <CardHeader>
        <CardTitle>Ticket</CardTitle>
        <CardDescription>Ancho del papel de la impresora térmica y mensaje al pie.</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({ ticketWidth: width, ticketFooter: footer });
          }}
        >
          <Field label="Ancho del papel" htmlFor="t-width">
            <NativeSelect id="t-width" value={width} onChange={(e) => setWidth(e.target.value as TicketWidth)}>
              <NativeSelectOption value="58">58 mm</NativeSelectOption>
              <NativeSelectOption value="80">80 mm</NativeSelectOption>
            </NativeSelect>
          </Field>
          <Field label="Mensaje al pie" htmlFor="t-footer" hint="Por ejemplo: ¡Gracias por su compra!">
            <Textarea
              id="t-footer"
              rows={3}
              maxLength={500}
              value={footer}
              onChange={(e) => setFooter(e.target.value)}
            />
          </Field>
          <div>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? <Spinner /> : null}
              Guardar ticket
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function PaymentMethodsCard() {
  const queryClient = useQueryClient();
  const methods = useQuery({
    queryKey: ["admin", "payment-methods"],
    queryFn: () => parseResponse(adminApi.api.v1.admin["payment-methods"].$get()),
  });
  const [name, setName] = useState("");
  const [kind, setKind] = useState<PaymentMethodKind>("other");
  const [requiresReference, setRequiresReference] = useState(false);

  const toggle = useMutation({
    mutationFn: (method: PaymentMethod) =>
      parseResponse(
        adminApi.api.v1.admin["payment-methods"][":id"].$patch({
          param: { id: method.id },
          json: { active: !method.active },
        }),
      ),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["admin", "payment-methods"] });
      toast.success(data.paymentMethod.active ? "Medio de pago activado." : "Medio de pago desactivado.");
    },
    onError: (e) => toast.error(apiErrorMessage(e, "No se pudo actualizar el medio de pago.")),
  });

  const create = useMutation({
    mutationFn: () =>
      parseResponse(
        adminApi.api.v1.admin["payment-methods"].$post({ json: { name: name.trim(), kind, requiresReference } }),
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "payment-methods"] });
      toast.success("Medio de pago agregado.");
      setName("");
      setKind("other");
      setRequiresReference(false);
    },
    onError: (e) => toast.error(apiErrorMessage(e, "No se pudo agregar el medio de pago.")),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Medios de pago</CardTitle>
        <CardDescription>
          Los medios desactivados dejan de aparecer en la caja. Las notas ya emitidas no cambian.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {methods.isPending ? <LoadingRows rows={3} /> : null}
        {methods.isError ? <ErrorState error={methods.error} onRetry={() => methods.refetch()} /> : null}
        {methods.data ? (
          <ul className="grid divide-y rounded-lg border">
            {methods.data.paymentMethods.map((method) => (
              <li key={method.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={method.active ? "font-medium" : "text-muted-foreground line-through"}>
                    {method.name}
                  </span>
                  <Badge variant="outline">{KIND_LABEL[method.kind]}</Badge>
                  {method.requiresReference ? <Badge variant="secondary">Pide referencia</Badge> : null}
                </div>
                <Button
                  size="sm"
                  variant={method.active ? "outline" : "default"}
                  disabled={toggle.isPending}
                  onClick={() => toggle.mutate(method)}
                >
                  {method.active ? "Desactivar" : "Activar"}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}

        <form
          className="grid gap-3 rounded-lg border border-dashed p-3 sm:grid-cols-[1fr_auto_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <Field label="Nuevo medio de pago" htmlFor="pm-name">
            <Input id="pm-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Tipo" htmlFor="pm-kind">
            <NativeSelect id="pm-kind" value={kind} onChange={(e) => setKind(e.target.value as PaymentMethodKind)}>
              {(Object.keys(KIND_LABEL) as PaymentMethodKind[]).map((k) => (
                <NativeSelectOption key={k} value={k}>
                  {KIND_LABEL[k]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <div className="flex items-end gap-3">
            <label className="flex h-8 items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4"
                checked={requiresReference}
                onChange={(e) => setRequiresReference(e.target.checked)}
              />
              Pide referencia
            </label>
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              {create.isPending ? <Spinner /> : null}
              Agregar
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
