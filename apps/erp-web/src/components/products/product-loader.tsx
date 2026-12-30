"use client";

import { useQuery } from "@tanstack/react-query";
import type { Product } from "@ticketya/erp-api/schemas/products";
import { type ReactNode, useState } from "react";
import { EmptyState, ErrorState } from "@/components/common";
import { useWorkspace } from "@/components/shell/workspace";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { productKey } from "./queries";

/**
 * `form`: starts with what the server has now, not with a copy of a moment ago, and once open a refresh
 * that fails does not close it.
 */
export function ProductLoader({
  id,
  form = false,
  children,
}: {
  id: string;
  form?: boolean;
  children: (product: Product) => ReactNode;
}) {
  const { api } = useWorkspace();
  const [opened, setOpened] = useState(false);
  const query = useQuery({
    queryKey: productKey(id),
    queryFn: async () => (await parseResponse(api.products[":id"].$get({ param: { id } }))).product,
    refetchOnMount: form ? "always" : true,
  });
  if (form && !opened && query.isSuccess && query.isFetchedAfterMount) setOpened(true);
  if (query.data && (form ? opened : !query.isError)) return children(query.data);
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
