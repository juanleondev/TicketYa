"use client";

import { EmptyState } from "@/components/common";
import { useWorkspace } from "@/components/shell/workspace";
import { NO_BRANCH } from "@/lib/branches";

/** What to show instead of something kept per branch while there is no branch to show it of. Null when there is. */
export function useBranchNotice(
  nothingYet = "Todavía no hay stock",
  afterChoosing = "Aquí verás lo que hay en sus almacenes.",
) {
  const { company, branches, branchFilter } = useWorkspace();
  if (!company) {
    return <EmptyState title={nothingYet} description="Primero registra los datos de tu empresa en Configuración." />;
  }
  if (branchFilter) return null;
  if (branches.length === 0) return <EmptyState title="No hay sucursales para ver" description={NO_BRANCH} />;
  return <EmptyState title="Elige una sucursal" description={afterChoosing} />;
}
