"use client";

import { useQuery } from "@tanstack/react-query";
import type { User } from "@ticketya/erp-api/schemas/users";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { EmptyState, ErrorState, PageHeader } from "@/components/common";
import { useWorkspace } from "@/components/shell/workspace";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { parseResponse } from "@/lib/api";
import { describePlaces, ROLE_LABELS } from "@/lib/users";
import { RemoveAccessDialog, UserAccessDialog } from "./user-dialogs";

/** Who enters the ERP. The people come from TicketYa; an owner gives them roles and branches here. */
export function UserSettings() {
  const { api, company, session } = useWorkspace();
  const [dialog, setDialog] = useState<ReactNode>(null);
  const close = () => setDialog(null);
  const enabled = company !== null && session.roles.includes("owner");
  const users = useQuery({
    enabled,
    queryKey: ["users"],
    queryFn: async () => (await parseResponse(api.users.$get())).users,
  });
  // The closed ones too: someone may still have one.
  const branches = useQuery({
    enabled,
    queryKey: ["branches", "all"],
    queryFn: async () => (await parseResponse(api.branches.$get({ query: { includeInactive: "true" } }))).branches,
  });

  function content() {
    if (!session.roles.includes("owner")) {
      return <EmptyState title="Solo para dueños" description="Pídele al dueño del negocio que cambie los accesos." />;
    }
    if (!company) {
      return (
        <EmptyState
          title="Primero registra tu empresa"
          description="Después podrás dar acceso a tu equipo."
          action={
            <Link href="/settings/company" className={buttonVariants({ variant: "outline", size: "lg" })}>
              Ir a Empresa
            </Link>
          }
        />
      );
    }
    const failed = [users, branches].filter((query) => query.isError);
    if (failed[0]) return <ErrorState error={failed[0].error} onRetry={() => failed.map((query) => query.refetch())} />;
    if (!users.data || !branches.data) {
      return (
        <div role="status" aria-label="Cargando">
          <Skeleton className="h-64 w-full" />
        </div>
      );
    }
    if (users.data.length === 0) return <EmptyState title="Todavía no hay usuarios" />;
    const all = branches.data;
    return (
      <ul className="divide-y rounded-xl border bg-card shadow-sm">
        {users.data.map((user) => (
          <UserRow
            key={user.id}
            user={user}
            isYou={user.id === session.user.id}
            places={describePlaces(user, all)}
            onChange={() => setDialog(<UserAccessDialog user={user} branches={all} onClose={close} />)}
            onRemove={() => setDialog(<RemoveAccessDialog user={user} onClose={close} />)}
          />
        ))}
      </ul>
    );
  }

  return (
    <>
      <PageHeader
        title="Usuarios"
        description="Aquí ves a quienes tienen cuenta en tu negocio de TicketYa. Elige quién entra al ERP, qué puede hacer y en qué sucursales."
      />
      {content()}
      {dialog}
    </>
  );
}

function UserRow({
  user,
  isYou,
  places,
  onChange,
  onRemove,
}: {
  user: User;
  isYou: boolean;
  places: { text: string; missing: boolean };
  onChange: () => void;
  onRemove: () => void;
}) {
  const hasAccess = user.roles.length > 0;
  return (
    <li aria-label={user.name} className="flex flex-wrap items-center gap-x-6 gap-y-3 p-4">
      <div className="min-w-0 flex-1 basis-56">
        <p className="truncate font-medium">
          {user.name}
          {isYou ? <span className="font-normal text-muted-foreground"> (tú)</span> : null}
        </p>
        <p className="truncate text-muted-foreground text-sm">{user.email}</p>
      </div>
      <div className="grid min-w-0 flex-1 basis-64 gap-1">
        {hasAccess ? (
          <>
            <div className="flex flex-wrap gap-1">
              {user.roles.map((role) => (
                <Badge key={role} variant="secondary">
                  {ROLE_LABELS[role].label}
                </Badge>
              ))}
            </div>
            <p className={places.missing ? "text-sm text-warning" : "text-muted-foreground text-sm"}>{places.text}</p>
          </>
        ) : (
          <p className="text-muted-foreground text-sm">Sin acceso al ERP</p>
        )}
      </div>
      <div className="flex basis-full justify-end gap-2 md:basis-52">
        {user.isTenantOwner ? (
          <p className="text-muted-foreground text-sm">Dueño del negocio</p>
        ) : (
          <>
            {hasAccess ? (
              <Button variant="ghost" size="lg" aria-label={`Quitar el acceso de ${user.name}`} onClick={onRemove}>
                Quitar
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="lg"
              aria-label={`${hasAccess ? "Cambiar el acceso de" : "Dar acceso a"} ${user.name}`}
              onClick={onChange}
            >
              {hasAccess ? "Cambiar" : "Dar acceso"}
            </Button>
          </>
        )}
      </div>
    </li>
  );
}
