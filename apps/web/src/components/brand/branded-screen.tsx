import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Logo } from "./logo";

/** Centered entry screen (home, login, onboarding) with the logo and a soft brand backdrop. */
export function BrandedScreen({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <main className="relative isolate flex min-h-dvh flex-col items-center justify-center overflow-hidden p-4">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[28rem] bg-[radial-gradient(60%_100%_at_50%_0%,color-mix(in_oklch,var(--primary)_14%,transparent),transparent)]"
      />
      <div className={cn("flex w-full max-w-md flex-col gap-6", className)}>
        <Logo className="self-center text-2xl" markClassName="size-10" />
        {children}
      </div>
      <p className="mt-10 text-muted-foreground text-xs">Notas de venta rápidas, incluso sin internet.</p>
    </main>
  );
}
