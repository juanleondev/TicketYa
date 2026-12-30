"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { SetUserRolesRequest, User } from "@ticketya/erp-api/schemas/users";
import { type Branches, ROLES, type Role } from "@ticketya/erp-api/session";
import { type ReactNode, useState } from "react";
import { FormDialog } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { InputError, parseResponse } from "@/lib/api";
import { needsBranches, ROLE_LABELS } from "@/lib/users";

interface NamedBranch {
  id: string;
  name: string;
  active: boolean;
}

function useSetAccess(user: User, onClose: () => void) {
  const { api, session } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ check, ...json }: SetUserRolesRequest & { check?: () => void }) => {
      check?.();
      return parseResponse(api.users[":userId"].roles.$put({ param: { userId: user.id }, json }));
    },
    // It may be refused because someone else changed it.
    onError: () => {
      queryClient.invalidateQueries({ queryKey: ["users"] });
    },
    onSuccess: async () => {
      // Their own menus and branches depend on it.
      if (user.id === session.user.id) return window.location.reload();
      // The branches too: someone may have been given one that this screen does not know.
      await Promise.all(["users", "branches"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
      onClose();
    },
  });
}

/** Roles, and the branches where they apply. Both are saved together. */
export function UserAccessDialog({
  user,
  branches,
  onClose,
}: {
  user: User;
  branches: readonly NamedBranch[];
  onClose: () => void;
}) {
  const [roles, setRoles] = useState<readonly Role[]>(user.roles);
  const [everywhere, setEverywhere] = useState(user.branches === "all");
  const [chosen, setChosen] = useState<readonly string[]>(user.branches === "all" ? [] : user.branches);
  const save = useSetAccess(user, onClose);
  const hasAccess = user.roles.length > 0;
  const asksBranches = needsBranches(roles);
  const selected: Branches = everywhere ? "all" : [...chosen];
  // A closed branch is offered only to who already has it.
  const offered = branches.filter(
    ({ id, active }) => active || (user.branches !== "all" && user.branches.includes(id)),
  );

  function submit() {
    const check = () => {
      if (roles.length === 0) throw new InputError("Elige al menos un rol.");
      // The API accepts it, but they would enter and see almost nothing.
      if (asksBranches && !everywhere && !offered.some(({ id, active }) => active && chosen.includes(id)))
        throw new InputError("Elige al menos una sucursal, o todas.");
    };
    save.mutate({
      roles: [...roles],
      // Always what is on the screen: they may have others by now. An owner or an accountant keeps theirs, for when they
      // have another role again.
      ...(asksBranches ? { branches: selected } : {}),
      check,
    });
  }

  return (
    <FormDialog
      title={`Acceso de ${user.name}`}
      description="Los cambios valen desde lo siguiente que haga en el ERP."
      submitLabel={hasAccess ? "Guardar acceso" : "Dar acceso"}
      pending={save.isPending}
      error={save.error}
      onClose={onClose}
      onSubmit={submit}
    >
      <Group legend="Qué puede hacer" disabled={save.isPending}>
        {ROLES.map((role) => (
          <Option
            key={role}
            type="checkbox"
            label={ROLE_LABELS[role].label}
            description={ROLE_LABELS[role].description}
            checked={roles.includes(role)}
            onChange={(on) => setRoles(ROLES.filter((other) => (other === role ? on : roles.includes(other))))}
          />
        ))}
      </Group>
      {asksBranches ? (
        <Group
          legend={roles.includes("accountant") ? "En qué sucursales registra" : "En qué sucursales"}
          disabled={save.isPending}
        >
          <Option
            type="radio"
            name="where"
            label="Todas"
            description="También las que abras después."
            checked={everywhere}
            onChange={() => setEverywhere(true)}
          />
          <Option
            type="radio"
            name="where"
            label="Solo algunas"
            checked={!everywhere}
            onChange={() => setEverywhere(false)}
          />
          {everywhere ? null : (
            <div className="ml-7 grid gap-1">
              {offered.map(({ id, name, active }) => (
                <Option
                  key={id}
                  type="checkbox"
                  label={active ? name : `${name} (desactivada)`}
                  checked={chosen.includes(id)}
                  onChange={(on) => setChosen(on ? [...chosen, id] : chosen.filter((other) => other !== id))}
                />
              ))}
            </div>
          )}
        </Group>
      ) : null}
    </FormDialog>
  );
}

export function RemoveAccessDialog({ user, onClose }: { user: User; onClose: () => void }) {
  const remove = useSetAccess(user, onClose);
  return (
    <FormDialog
      title={`Quitar el acceso de ${user.name}`}
      description="Ya no podrá entrar al ERP. Lo que registró se conserva, y su cuenta de TicketYa no cambia."
      submitLabel="Quitar acceso"
      destructive
      pending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onSubmit={() => remove.mutate({ roles: [] })}
    />
  );
}

/** `disabled` while it saves: what is changed then would be lost when the dialog closes. */
function Group({ legend, disabled, children }: { legend: string; disabled: boolean; children: ReactNode }) {
  return (
    <fieldset disabled={disabled} className="grid gap-1 disabled:opacity-60">
      <legend className="mb-1 font-medium text-sm">{legend}</legend>
      {children}
    </fieldset>
  );
}

function Option({
  label,
  description,
  onChange,
  ...props
}: {
  type: "checkbox" | "radio";
  name?: string;
  label: string;
  description?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-muted lg:min-h-9">
      <input
        {...props}
        className="size-4 shrink-0 accent-primary"
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="text-sm">
        <span className="block font-medium">{label}</span>
        {description ? <span className="block text-muted-foreground">{description}</span> : null}
      </span>
    </label>
  );
}
