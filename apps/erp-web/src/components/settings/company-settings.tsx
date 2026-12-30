"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, Fragment, useState } from "react";
import { PageHeader } from "@/components/common";
import { FormError, SaveButton, Section, TextField } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { parseResponse } from "@/lib/api";
import { changesFrom, optionalText, text } from "@/lib/forms";
import { IgvSection } from "./igv-section";
import { LogoSection } from "./logo-section";

export function CompanySettings() {
  const { company, session } = useWorkspace();
  const canEdit = session.roles.includes("owner");
  return (
    <>
      <PageHeader title="Empresa" description="Sus datos, su logo y la tasa de IGV." />
      <div className="grid gap-6">
        {/* `key`: once registered, the form starts again with what was saved. */}
        <CompanyForm key={company?.id ?? "new"} canEdit={canEdit} />
        {company ? (
          <>
            <LogoSection logoId={company.logoId} canEdit={canEdit} />
            <IgvSection canEdit={canEdit} />
          </>
        ) : null}
      </div>
    </>
  );
}

function CompanyForm({ canEdit }: { canEdit: boolean }) {
  const { api, company } = useWorkspace();
  const queryClient = useQueryClient();
  // What the fields started with. The company of the workspace may be newer: another person's change.
  const [opened, setOpened] = useState(company);
  // Each save starts the fields again with what the server has, so that they always match `opened`.
  const [saves, setSaves] = useState(0);
  const save = useMutation({
    mutationFn: async (data: FormData) => {
      const values = {
        ruc: text(data, "ruc"),
        legalName: text(data, "legalName"),
        address: optionalText(data, "address"),
        ubigeo: optionalText(data, "ubigeo"),
      };
      if (!opened) return parseResponse(api.company.$post({ json: values }));
      const json = changesFrom(opened, values);
      return json ? parseResponse(api.company.$patch({ json })) : null;
    },
    // The company may be registered already, by someone else.
    onError: () => queryClient.invalidateQueries({ queryKey: ["company"] }),
    // Everything: registering the company also creates its first branch.
    onSuccess: (saved) => {
      if (saved) {
        setOpened(saved.company);
        setSaves((count) => count + 1);
      }
      return queryClient.invalidateQueries();
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!save.isPending) save.mutate(new FormData(event.currentTarget));
  }

  // Nor while saving: it would be lost when the fields start again.
  const readOnly = !canEdit || save.isPending;
  if (!company && !canEdit) {
    return <p className="text-muted-foreground text-sm">Pide al dueño que registre los datos de la empresa.</p>;
  }
  return (
    <Section
      title="Datos de la empresa"
      description={
        company
          ? "Salen en todos tus comprobantes. Escríbelos igual que en tu ficha RUC."
          : "Escríbelos igual que en tu ficha RUC. Al registrarla creamos tu primera sucursal, con su almacén y sus series."
      }
    >
      <form className="grid gap-4 md:grid-cols-2" onSubmit={submit} onChange={() => save.reset()}>
        <Fragment key={saves}>
          <TextField
            name="ruc"
            label="RUC"
            defaultValue={opened?.ruc}
            readOnly={readOnly}
            required
            inputMode="numeric"
            maxLength={11}
            pattern="\d{11}"
            title="El RUC tiene 11 dígitos."
          />
          <TextField
            name="legalName"
            label="Razón social"
            defaultValue={opened?.legalName}
            readOnly={readOnly}
            required
            maxLength={200}
          />
          <TextField
            name="address"
            label="Dirección fiscal"
            defaultValue={opened?.address ?? ""}
            readOnly={readOnly}
            maxLength={300}
          />
          <UbigeoField defaultValue={opened?.ubigeo} readOnly={readOnly} />
        </Fragment>
        {canEdit ? (
          <div className="grid gap-3 md:col-span-2">
            <FormError error={save.error} />
            <div className="flex items-center gap-3">
              <SaveButton pending={save.isPending}>{company ? "Guardar cambios" : "Registrar empresa"}</SaveButton>
              <p role="status" className="text-sm text-success">
                {save.isSuccess ? "Datos guardados." : ""}
              </p>
            </div>
          </div>
        ) : null}
      </form>
    </Section>
  );
}

export function UbigeoField({ defaultValue, readOnly }: { defaultValue?: string | null; readOnly?: boolean }) {
  return (
    <TextField
      name="ubigeo"
      label="Ubigeo"
      hint="Código del distrito, 6 dígitos. Por ejemplo, 150101 es Lima."
      defaultValue={defaultValue ?? ""}
      readOnly={readOnly}
      inputMode="numeric"
      maxLength={6}
      pattern="(0[1-9]|1\d|2[0-5])\d{4}"
      title="El ubigeo tiene 6 dígitos y empieza con el código de tu departamento, de 01 a 25."
    />
  );
}
