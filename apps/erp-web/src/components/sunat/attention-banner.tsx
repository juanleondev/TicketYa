"use client";

import { useQueryClient } from "@tanstack/react-query";
import { TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { describeCounts } from "@/lib/sunat-attention";
import { ATTENTION_KEY, useAttention } from "./use-attention";

export const ATTENTION_PATH = "/sales/attention";

/** On every screen and for every branch the user may see, while SUNAT has not accepted something and somebody has to know. */
export function AttentionBanner() {
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { data } = useAttention();
  // When the user moves, not on a timer: a screen left open at night would keep the database awake.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs when the path changes.
  useEffect(() => {
    queryClient.refetchQueries({ queryKey: ATTENTION_KEY, type: "active", stale: true });
  }, [pathname, queryClient]);

  const paused = data?.sending === "paused";
  if (!data || pathname === ATTENTION_PATH) return null;
  const { counts, total, voidTotal, guides } = data;
  const guidesPaused = guides.sending === "paused";
  if (total === 0 && voidTotal === 0 && guides.total === 0 && !paused && !guidesPaused) return null;
  const message = [
    paused ? "El envío a SUNAT está en pausa." : null,
    data.sending === "not_ready" && total + voidTotal > 0 ? "La conexión con SUNAT no está lista." : null,
    total > 0 ? `Comprobantes que SUNAT no ha aceptado: ${describeCounts(counts)}.` : null,
    voidTotal > 0 ? `Anulaciones que SUNAT no confirmó: ${voidTotal}.` : null,
    guidesPaused ? "El envío de guías a SUNAT está en pausa." : null,
    guides.total > 0 ? `Guías que SUNAT no ha aceptado: ${guides.total}.` : null,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-destructive/10 px-4 py-2 text-sm md:px-6 lg:px-8 print:hidden"
    >
      <TriangleAlertIcon className="size-4 shrink-0 text-destructive" aria-hidden />
      <p className="min-w-0 flex-1">{message}</p>
      <Link href={ATTENTION_PATH} className="py-1 font-medium text-primary underline underline-offset-4">
        Revisar
      </Link>
    </div>
  );
}
