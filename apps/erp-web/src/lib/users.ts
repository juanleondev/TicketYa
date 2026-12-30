import type { User } from "@ticketya/erp-api/schemas/users";
import { type Branches, branchScope, type Role } from "@ticketya/erp-api/session";

export const ROLE_LABELS: Record<Role, { label: string; description: string }> = {
  owner: { label: "Dueño", description: "Hace todo, en todas las sucursales, y da acceso a los demás." },
  sales: { label: "Ventas", description: "Vende y emite comprobantes en sus sucursales." },
  warehouse: { label: "Almacén", description: "Recibe compras y mueve stock en sus sucursales." },
  accountant: {
    label: "Contador",
    description:
      "Consulta y exporta todo, en todas las sucursales. También corrige el tipo de cambio, da crédito y elimina clientes y proveedores.",
  },
};

export const describeRoles = (roles: readonly Role[]) => roles.map((role) => ROLE_LABELS[role].label).join(", ");

/** Whether their branches matter: an owner works in all of them, and an accountant alone registers nothing. */
export const needsBranches = (roles: readonly Role[]) =>
  !roles.includes("owner") && roles.some((role) => role !== "accountant");

type NamedBranch = { id: string; name: string; active: boolean };

function describeList(branches: Branches, all: readonly NamedBranch[]): string {
  if (branches === "all") return "todas las sucursales";
  const names = all
    .filter(({ id }) => branches.includes(id))
    .map(({ name, active }) => (active ? name : `${name} (desactivada)`));
  return names.join(", ");
}

/** Where they work, in words; `missing` when they have a role but no open branch. */
export function describePlaces(user: Pick<User, "roles" | "branches">, all: readonly NamedBranch[]) {
  const { write } = branchScope(user);
  const where = describeList(write, all);
  if (user.roles.includes("accountant") && write !== "all") {
    return { text: where ? `Registra en ${where}. Consulta todas.` : "Consulta todas las sucursales", missing: false };
  }
  const open = write === "all" || all.some(({ id, active }) => active && write.includes(id));
  const text = where && where[0]?.toUpperCase() + where.slice(1);
  return { text: text || "Sin sucursal", missing: !open };
}
