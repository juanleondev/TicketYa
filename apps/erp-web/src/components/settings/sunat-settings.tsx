"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CERTIFICATE_MAX_BYTES, type SaveSunatAccountRequest } from "@ticketya/erp-api/schemas/sunat-account";
import { TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { EmptyState, ErrorState } from "@/components/common";
import { Field, FormDialog, Section, TextField } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { useRefreshSending, waitForAnswer } from "@/components/sunat/use-attention";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorStatus, InputError, parseResponse } from "@/lib/api";
import { readBase64 } from "@/lib/files";
import { text } from "@/lib/forms";
import { describeProblem, expiresSoon, lastDay, needsBoth, type SunatAccount } from "@/lib/sunat-account";

const QUERY_KEY = ["sunat-account"];

type Change = "certificate" | "sol" | "guides" | "both";

export function SunatSettings() {
  const { api, company } = useWorkspace();
  const [changing, setChanging] = useState<Change | null>(null);
  const [removing, setRemoving] = useState(false);
  const account = useQuery({
    queryKey: QUERY_KEY,
    enabled: company !== null,
    queryFn: async () => {
      try {
        return (await parseResponse(api["sunat-account"].$get())).sunatAccount;
      } catch (error) {
        if (apiErrorStatus(error) === 404) return null;
        throw error;
      }
    },
  });

  if (!company) {
    return (
      <EmptyState
        title="Primero registra tu empresa"
        description="El certificado y el usuario SOL son de su RUC."
        action={
          <Link href="/settings/company" className={buttonVariants({ size: "lg", className: "mt-2 h-11 lg:h-9" })}>
            Registrar empresa
          </Link>
        }
      />
    );
  }
  if (account.data === undefined) {
    if (account.isError) return <ErrorState error={account.error} onRetry={() => account.refetch()} />;
    return (
      <div className="grid gap-6" role="status" aria-label="Cargando">
        <Skeleton className="h-36 w-full" />
        <Skeleton className="h-36 w-full" />
      </div>
    );
  }

  const saved = account.data;
  return (
    <>
      {saved ? (
        <Saved account={saved} onChange={setChanging} onRemove={() => setRemoving(true)} />
      ) : (
        <EmptyState
          title="Todavía no registras tu certificado"
          description="Ten a la mano el archivo .pfx o .p12 con su contraseña, y un usuario SOL secundario."
          action={
            <Button size="lg" className="mt-2 h-11 lg:h-9" onClick={() => setChanging("both")}>
              Registrar certificado
            </Button>
          }
        />
      )}
      {changing ? <AccountDialog change={changing} account={saved} onClose={() => setChanging(null)} /> : null}
      {removing ? <RemoveDialog onClose={() => setRemoving(false)} /> : null}
    </>
  );
}

function Saved({
  account,
  onChange,
  onRemove,
}: {
  account: SunatAccount;
  onChange: (change: Change) => void;
  onRemove: () => void;
}) {
  const { certificate, solUser, guides } = account;
  const problem = describeProblem(account);
  const both = needsBoth(account);
  const soon = expiresSoon(certificate);
  const change = (what: Change, label: string) => (
    <Button variant="outline" size="lg" className="h-11 lg:h-9" onClick={() => onChange(what)}>
      {label}
    </Button>
  );
  return (
    <div className="grid gap-6">
      {problem ? (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>No se puede enviar nada a SUNAT</AlertTitle>
          <AlertDescription>
            <p>{problem}</p>
            {both ? <div className="mt-2">{change("both", "Registrar de nuevo")}</div> : null}
          </AlertDescription>
        </Alert>
      ) : null}
      <Section
        title="Certificado digital"
        description="Firma tus comprobantes. Una vez guardado, nadie puede volver a verlo ni descargarlo."
        actions={both ? null : change("certificate", "Cambiar certificado")}
      >
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="tabular-nums">Vale hasta el {lastDay(certificate)}</span>
          {account.problem === "expired" ? (
            <Badge variant="destructive">Vencido</Badge>
          ) : soon ? (
            <Badge variant="destructive">{soon}</Badge>
          ) : (
            <Badge variant="secondary">Vigente</Badge>
          )}
        </p>
        {certificate.namesRuc ? null : (
          <p className="mt-3 flex gap-2 text-sm text-warning">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            Este certificado no dice de qué RUC es y SUNAT podría rechazarlo. Confirma que es el de tu empresa.
          </p>
        )}
      </Section>
      <Section
        title="Usuario SOL"
        description="Entra a SUNAT para enviar tus comprobantes. La contraseña no se vuelve a mostrar."
        actions={both ? null : change("sol", "Cambiar usuario SOL")}
      >
        <p className="font-medium text-sm">{solUser}</p>
      </Section>
      <Section
        title="Credenciales de guías"
        description="Solo para enviar guías de remisión. La clave no se vuelve a mostrar."
        actions={both ? null : change("guides", guides ? "Cambiar credenciales" : "Registrar credenciales")}
      >
        {guides ? (
          <p className="break-all font-medium text-sm">{guides.clientId}</p>
        ) : (
          <p className="text-muted-foreground text-sm">Todavía no las registras.</p>
        )}
      </Section>
      <div>
        <Button variant="ghost" size="lg" className="h-11 lg:h-9" onClick={onRemove}>
          Eliminar certificado y usuario SOL
        </Button>
      </div>
    </div>
  );
}

const TITLES: Record<Change, string> = {
  both: "Registrar certificado y usuario SOL",
  certificate: "Cambiar certificado",
  sol: "Cambiar usuario SOL",
  guides: "Credenciales de guías",
};

async function toRequest(change: Change, data: FormData): Promise<SaveSunatAccountRequest> {
  const request: SaveSunatAccountRequest = {};
  if (change === "guides") {
    request.guides = { clientId: text(data, "clientId"), clientSecret: text(data, "clientSecret") };
    return request;
  }
  if (change !== "sol") {
    const file = data.get("certificate") as File;
    if (file.size === 0) throw new InputError("El archivo está vacío. Elige otro.");
    if (file.size > CERTIFICATE_MAX_BYTES) {
      throw new InputError("El archivo pesa más de 64 KB: no parece un certificado. Debe ser .pfx o .p12.");
    }
    // Passwords go as they were typed, with their spaces.
    request.certificate = { data: await readBase64(file), password: String(data.get("certificatePassword")) };
  }
  if (change !== "certificate") {
    request.sol = { user: text(data, "solUser"), password: String(data.get("solPassword")) };
  }
  return request;
}

function AccountDialog({
  change,
  account,
  onClose,
}: {
  change: Change;
  account: SunatAccount | null;
  onClose: () => void;
}) {
  const { api } = useWorkspace();
  const queryClient = useQueryClient();
  const refreshSending = useRefreshSending();
  const save = useMutation({
    mutationFn: async (data: FormData) =>
      parseResponse(api["sunat-account"].$put({ json: await toRequest(change, data) })),
    // What was sent has the passwords: forget it as soon as the dialog closes.
    gcTime: 0,
    // It may be saved, with only the answer lost.
    onError: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onSuccess: ({ sunatAccount }) => {
      queryClient.setQueryData(QUERY_KEY, sunatAccount);
      onClose();
      // What was waiting is sent with it, and SUNAT may refuse it.
      waitForAnswer().then(refreshSending);
    },
  });
  return (
    <FormDialog
      title={TITLES[change]}
      description={
        change === "guides"
          ? "Créalas en SUNAT con tu Clave SOL, en “Credenciales de API SUNAT”."
          : account && change !== "both"
            ? "Reemplaza al que tienes guardado."
            : "Se guardan cifrados y nadie puede volver a verlos."
      }
      submitLabel="Guardar"
      pending={save.isPending}
      error={save.error}
      onClose={onClose}
      onSubmit={(data) => save.mutate(data)}
    >
      {change === "guides" ? (
        <>
          <TextField
            name="clientId"
            label="ID"
            hint="SUNAT lo llama client_id."
            required
            pattern="\s*[A-Za-z0-9\-]{8,100}\s*"
            title="Solo letras, números y guiones."
            autoCapitalize="none"
            spellCheck={false}
          />
          <Secret name="clientSecret" label="Clave" hint="SUNAT la llama client_secret." required />
        </>
      ) : null}
      {change === "sol" || change === "guides" ? null : (
        <Group title="Certificado digital" shown={change === "both"}>
          <Field label="Archivo" htmlFor="certificate" hint="Termina en .pfx o .p12.">
            <Input
              id="certificate"
              name="certificate"
              type="file"
              accept=".pfx,.p12,application/x-pkcs12"
              required
              className="h-11 lg:h-9"
            />
          </Field>
          <Secret name="certificatePassword" label="Contraseña del certificado" hint="Vacía, si no tiene." />
        </Group>
      )}
      {change === "certificate" || change === "guides" ? null : (
        <Group title="Usuario SOL" shown={change === "both"}>
          <TextField
            name="solUser"
            label="Usuario"
            hint="Uno secundario, solo para enviar comprobantes. Sin el RUC."
            required
            pattern="\s*[A-Za-z0-9]{3,20}\s*"
            title="De 3 a 20 letras o números, sin el RUC."
            autoCapitalize="none"
            spellCheck={false}
          />
          <Secret name="solPassword" label="Contraseña SOL" required />
        </Group>
      )}
    </FormDialog>
  );
}

function Group({ title, shown, children }: { title: string; shown: boolean; children: ReactNode }) {
  return (
    <fieldset className="grid gap-4">
      {shown ? <legend className="mb-3 font-medium">{title}</legend> : null}
      {children}
    </fieldset>
  );
}

/** `new-password`: the browser must not fill in the one the user enters TicketYa with. */
const Secret = (props: { name: string; label: string; hint?: string; required?: boolean }) => (
  <TextField {...props} type="password" autoComplete="new-password" maxLength={100} />
);

function RemoveDialog({ onClose }: { onClose: () => void }) {
  const { api } = useWorkspace();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => parseResponse(api["sunat-account"].$delete()),
    // Someone else may have deleted it.
    onError: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onSuccess: () => {
      queryClient.setQueryData(QUERY_KEY, null);
      onClose();
    },
  });
  return (
    <FormDialog
      title="Eliminar certificado y usuario SOL"
      description="Se eliminan también las credenciales de guías. No podrás enviar comprobantes a SUNAT hasta que registres otros."
      submitLabel="Eliminar"
      destructive
      pending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onSubmit={() => remove.mutate()}
    />
  );
}
