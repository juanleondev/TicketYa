"use client";

import { useMutation } from "@tanstack/react-query";
import type { Product } from "@ticketya/erp-api/schemas/products";
import { CopyIcon, PencilIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormDialog } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { Button, buttonVariants } from "@/components/ui/button";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { PRODUCTS_PATH } from "@/lib/products";
import { cn } from "@/lib/utils";
import { useProductCache } from "./queries";

export function ProductActions({ product }: { product: Product }) {
  const [open, setOpen] = useState<"active" | "delete" | null>(null);
  const path = `${PRODUCTS_PATH}/${product.id}`;
  const close = () => setOpen(null);
  return (
    <>
      <Link href={`${path}/edit`} className={cn(buttonVariants({ size: "lg" }))}>
        <PencilIcon /> Editar
      </Link>
      <Link
        href={`${PRODUCTS_PATH}/new?from=${product.id}`}
        className={cn(buttonVariants({ variant: "outline", size: "lg" }))}
      >
        <CopyIcon /> Duplicar
      </Link>
      <Button variant="outline" size="lg" onClick={() => setOpen("active")}>
        {product.active ? "Desactivar" : "Activar"}
      </Button>
      <Button variant="destructive" size="lg" onClick={() => setOpen("delete")}>
        Eliminar
      </Button>
      {open === "active" ? <ActiveDialog product={product} onClose={close} /> : null}
      {open === "delete" ? <DeleteDialog product={product} onClose={close} /> : null}
    </>
  );
}

function ActiveDialog({ product, onClose }: { product: Product; onClose: () => void }) {
  const { api } = useWorkspace();
  const cache = useProductCache();
  // What the dialog asks, even if the product changes behind it.
  const [active] = useState(!product.active);
  const save = useMutation({
    mutationFn: () => parseResponse(api.products[":id"].$patch({ param: { id: product.id }, json: { active } })),
    // Only when it was deleted. Otherwise on closing: a page that fails to load would take this dialog with it.
    onError: (error) => {
      if (apiErrorStatus(error) === 404) cache.reload(product.id);
    },
    onSuccess: async (saved) => {
      await cache.saved(saved.product);
      onClose();
    },
  });
  return (
    <FormDialog
      title={active ? "¿Activar este producto?" : "¿Desactivar este producto?"}
      description={
        active
          ? `${product.name} se podrá volver a comprar y vender.`
          : `${product.name} no se podrá comprar ni vender. Conserva sus datos y lo puedes activar cuando quieras.`
      }
      submitLabel={active ? "Activar" : "Desactivar"}
      pending={save.isPending}
      error={save.error}
      onClose={() => {
        if (save.isError) cache.reload(product.id);
        onClose();
      }}
      onSubmit={() => save.mutate()}
    />
  );
}

function DeleteDialog({ product, onClose }: { product: Product; onClose: () => void }) {
  const { api } = useWorkspace();
  const router = useRouter();
  const cache = useProductCache();
  // The same for every attempt, so repeating one whose answer was lost works.
  const [key] = useState(() => crypto.randomUUID());
  const remove = useMutation({
    mutationFn: () =>
      parseResponse(
        api.products[":id"].$delete({ param: { id: product.id } }, { headers: { "Idempotency-Key": key } }),
      ),
    // 404: someone else deleted it, and the page says so once it loads again.
    onError: (error) => {
      if (apiErrorStatus(error) === 404) cache.reload(product.id);
    },
    onSuccess: () => cache.deleted(product.id),
  });
  return (
    <FormDialog
      title="¿Eliminar este producto?"
      description={`${product.name} dejará de aparecer en tus listas. Sus datos se conservan en el historial.`}
      submitLabel="Eliminar"
      destructive
      pending={remove.isPending || remove.isSuccess}
      error={remove.error}
      onClose={() => {
        // It may have been deleted, with only the answer lost.
        if (remove.isError) cache.reload(product.id);
        onClose();
      }}
      // Here and not in the mutation, so that it does nothing when the user already left the page.
      onSubmit={() => remove.mutate(undefined, { onSuccess: () => router.replace(PRODUCTS_PATH) })}
    />
  );
}
