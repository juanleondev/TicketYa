"use client";

import { EmptyState } from "@/components/common";
import { useBranchNotice } from "@/components/inventory/branch-notice";
import { useWorkspace } from "@/components/shell/workspace";
import { canSeeDebts } from "@/lib/collections";

/** What to show instead of the debts, when there is no branch to show them of or they may not be seen. */
export function useCollectionsNotice() {
  const { session } = useWorkspace();
  const notice = useBranchNotice("Todavía no hay cobranzas", "Aquí verás lo que deben sus clientes.");
  if (canSeeDebts(session.roles)) return notice;
  return <EmptyState title="No tienes acceso a las cobranzas" description="Pídeselo al dueño del negocio." />;
}
