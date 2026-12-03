"use client";

import { PinLock } from "@/components/pos/pin-lock";
import { usePosSession } from "@/components/pos/pos-context";
import { SaleScreen } from "@/components/pos/sale-screen";
import { useBootstrap } from "@/lib/pos/hooks";

export default function PosPage() {
  const { seller } = usePosSession();
  const bootstrap = useBootstrap();
  if (!bootstrap) return null;
  return seller ? <SaleScreen bootstrap={bootstrap} /> : <PinLock />;
}
