"use client";

import { createContext, type ReactNode, use, useEffect, useMemo, useReducer, useState } from "react";
import type { LocalSeller } from "@/lib/local-db";
import { type CartAction, type CartState, cartReducer, emptyCart } from "@/lib/pos/cart";
import { useSellers } from "@/lib/pos/hooks";

/**
 * Session state of the register that survives navigating between the sale
 * screen and the history: the unlocked seller and the cart in progress.
 * Kept in memory on purpose, so a reload asks for the PIN again.
 */
interface PosSession {
  seller: LocalSeller | null;
  unlock: (seller: LocalSeller) => void;
  lock: () => void;
  cart: CartState;
  dispatch: (action: CartAction) => void;
}

const PosSessionContext = createContext<PosSession | null>(null);

export function PosSessionProvider({ children }: { children: ReactNode }) {
  const [seller, setSeller] = useState<LocalSeller | null>(null);
  const [cart, dispatch] = useReducer(cartReducer, emptyCart);
  const sellers = useSellers();

  // Lock when the seller lost their PIN (or was removed) in the last sync.
  useEffect(() => {
    if (seller && sellers && !sellers.some((s) => s.id === seller.id && s.pinHash === seller.pinHash)) {
      setSeller(null);
    }
  }, [seller, sellers]);

  const value = useMemo<PosSession>(
    () => ({ seller, unlock: setSeller, lock: () => setSeller(null), cart, dispatch }),
    [seller, cart],
  );
  return <PosSessionContext value={value}>{children}</PosSessionContext>;
}

export function usePosSession(): PosSession {
  const session = use(PosSessionContext);
  if (!session) throw new Error("usePosSession must be used inside <PosSessionProvider>");
  return session;
}
