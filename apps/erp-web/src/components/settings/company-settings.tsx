"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, Fragment, useState } from "react";
import { PageHeader } from "@/components/common";
import { FormError, SaveButton, Section, TextField } from "@/components/form/fields";
import { moveWithKeys } from "@/components/form/form-keys";
import { useLeaveGuard } from "@/components/form/leave-guard";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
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
        <CompanyForm canEdit={canEdit} />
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
  const [version, setVersion] = useState(0);
  const [changed, setChanged] = useState(false);
  const guard = useLeaveGuard(changed);
  function startAgain(current: typeof company) {
    setOpened(current);
    setChanged(false);
    setVersion((count) => count + 1);
  }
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
      // Without changes it still reads what the server has, which may be newer than the fields.
      return json ? parseResponse(api.company.$patch({ json })) : parseResponse(api.company.$get());
    },
    // The company may be registered already, by someone else.
    onError: () => {
      queryClient.invalidateQueries({ queryKey: ["company"] });
    },
    // Everything: registering the company also creates its first branch.
    onSuccess: (saved) => {
      startAgain(saved.company);
      return queryClient.invalidateQueries();
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!save.isPending) save.mutate(new FormData(event.currentTarget));
  }

  // Nor while saving: it would be lost when the fields start again.
  const readOnly = !canEdit || save.isPending;
  // Who only reads has nothing typed to protect.
  const shown = canEdit ? opened : company;
  // Someone else registered it with this form open.
  const taken = canEdit && !opened && company && !save.isPending;
  if (!company && !canEdit) {
    return <p className="text-muted-foreground text-sm">Pide al dueño que registre los datos de la empresa.</p>;
  }
  return (
    <Section
      title="Datos de la empresa"
      description={
        shown
          ? "Salen en todos tus comprobantes. Escríbelos igual que en tu ficha RUC."
          : "Escríbelos igual que en tu ficha RUC. Al registrarla creamos tu primera sucursal, con su almacén y sus series."
      }
    >
      <form
        className="grid gap-4 md:grid-cols-2"
        onSubmit={submit}
        onKeyDown={moveWithKeys}
        onChange={() => {
          setChanged(true);
          save.reset();
        }}
      >
        <Fragment key={canEdit ? version : JSON.stringify(company)}>
          <TextField
            name="ruc"
            label="RUC"
            defaultValue={shown?.ruc}
            readOnly={readOnly}
            required
            inputMode="numeric"
            // No `maxLength`: it would cut a RUC pasted with a space in front.
            pattern="\s*\d{11}\s*"
            title="El RUC tiene 11 dígitos."
          />
          <TextField
            name="legalName"
            label="Razón social"
            defaultValue={shown?.legalName}
            readOnly={readOnly}
            required
            maxLength={200}
          />
          <TextField
            name="address"
            label="Dirección fiscal"
            defaultValue={shown?.address ?? ""}
            readOnly={readOnly}
            maxLength={300}
          />
          <UbigeoField defaultValue={shown?.ubigeo} readOnly={readOnly} />
        </Fragment>
        {taken ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm md:col-span-2">
            <p>Otra persona ya registró la empresa. Lo que escribiste aquí no se guardó.</p>
            <Button type="button" variant="outline" size="lg" onClick={() => startAgain(company)}>
              Ver los datos registrados
            </Button>
          </div>
        ) : canEdit ? (
          <div className="grid gap-3 md:col-span-2">
            <FormError error={save.error} />
            <div className="flex items-center gap-3">
              <SaveButton pending={save.isPending}>{opened ? "Guardar cambios" : "Registrar empresa"}</SaveButton>
              <p role="status" className="text-sm text-success">
                {save.isSuccess ? "Datos guardados." : ""}
              </p>
            </div>
          </div>
        ) : null}
      </form>
      {guard.dialog}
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
      pattern="\s*(0[1-9]|1\d|2[0-5])\d{4}\s*"
      title="El ubigeo tiene 6 dígitos y empieza con el código de tu departamento, de 01 a 25."
    />
  );
}
