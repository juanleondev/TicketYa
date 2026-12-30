"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Those with something typed. With a form over another, only the one on top asks, once for both. */
const guards: symbol[] = [];

/** The link of this app that a click opens in this tab, or null. */
function linkOf(event: MouseEvent): string | null {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return null;
  const link = event.target instanceof Element ? event.target.closest("a") : null;
  if (!link?.href || link.hasAttribute("download") || (link.target && link.target !== "_self")) return null;
  const url = new URL(link.href);
  const here = window.location;
  // Another site, or closing the tab: the browser asks, see `beforeunload`.
  if (url.origin !== here.origin || (url.pathname === here.pathname && url.search === here.search)) return null;
  return url.pathname + url.search + url.hash;
}

/**
 * Asks before losing what was typed, while `changed`: on a link, on going back, on reloading or
 * closing the tab, and on whatever is given to `ask`. Render `dialog` inside the form.
 *
 * Browsers without the Navigation API do not let a page stop its back button: there it only asks
 * for the rest.
 */
export function useLeaveGuard(changed: boolean): { ask: (leave: () => void) => void; dialog: ReactNode } {
  const router = useRouter();
  const [leave, setLeave] = useState<(() => void) | null>(null);
  // They already said yes.
  const leaving = useRef(false);

  useEffect(() => {
    if (!changed) return;
    leaving.current = false;
    const guard = Symbol();
    guards.push(guard);
    const askFor = (action: () => void) => setLeave(() => action);

    const onUnload = (event: BeforeUnloadEvent) => {
      if (!leaving.current) event.preventDefault();
    };
    const onClick = (event: MouseEvent) => {
      const href = guards.at(-1) === guard && linkOf(event);
      if (!href) return;
      event.preventDefault();
      // Before Next sees it.
      event.stopPropagation();
      askFor(() => router.push(href));
    };
    const onNavigate = (event: NavigateEvent) => {
      if (guards.at(-1) !== guard || leaving.current || event.navigationType !== "traverse" || !event.cancelable)
        return;
      event.preventDefault();
      const { key } = event.destination;
      askFor(() => window.navigation.traverseTo(key));
    };

    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("click", onClick, true);
    window.navigation?.addEventListener("navigate", onNavigate);
    return () => {
      guards.splice(guards.indexOf(guard), 1);
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("click", onClick, true);
      window.navigation?.removeEventListener("navigate", onNavigate);
    };
  }, [changed, router]);

  return {
    ask: (action) => (changed ? setLeave(() => action) : action()),
    dialog: (
      <Dialog open={leave !== null} onOpenChange={(open) => (open ? undefined : setLeave(null))}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>¿Sales sin guardar?</DialogTitle>
            <DialogDescription>Vas a perder lo que escribiste.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" className="h-11 lg:h-9" onClick={() => setLeave(null)}>
              Seguir editando
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="lg"
              className="h-11 lg:h-9"
              onClick={() => {
                leaving.current = true;
                setLeave(null);
                leave?.();
              }}
            >
              Salir sin guardar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    ),
  };
}
