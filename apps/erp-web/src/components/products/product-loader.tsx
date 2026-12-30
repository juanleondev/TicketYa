"use client";

import { useQuery } from "@tanstack/react-query";
import type { Product } from "@ticketya/erp-api/schemas/products";
import type { ReactNode } from "react";
import { EmptyState, ErrorState } from "@/components/common";
import { useWorkspace } from "@/components/shell/workspace";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { productKey } from "./queries";

/** Once loaded, a refresh that fails keeps what is on the screen, such as a form being filled in. */
export function ProductLoader({ id, children }: { id: string; children: (product: Product) => ReactNode }) {
  const { api } = useWorkspace();
  const query = useQuery({
    queryKey: productKey(id),
    queryFn: async () => (await parseResponse(api.products[":id"].$get({ param: { id } }))).product,
  });
  if (query.data) return children(query.data);
  // 400: the address was typed or cut, and it is not an id.
  if ([400, 404].includes(apiErrorStatus(query.error) ?? 0)) {
    return <EmptyState title="No encontramos este producto" description="Puede que el enlace esté incompleto." />;
  }
  if (query.isError) return <ErrorState error={query.error} onRetry={query.refetch} />;
  return <LoadingProduct />;
}

export function LoadingProduct() {
  return (
    <div className="grid gap-3" role="status" aria-label="Cargando">
      <Skeleton className="h-8 w-72 max-w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
