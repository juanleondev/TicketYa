"use client";

import { type ReactNode, useEffect } from "react";
import { Logo } from "@/components/brand/logo";
import { SignOutButton } from "@/components/sign-out-button";
import { buttonVariants } from "@/components/ui/button";
import { forgetSignIn } from "@/lib/sign-in";
import { cn } from "@/lib/utils";

/** What someone who is not in the ERP sees: why, and what they can do. */
export function EntryScreen({ title, message, children }: { title: string; message: string; children: ReactNode }) {
  useEffect(forgetSignIn, []);
  return (
    <main className="grid min-h-dvh place-content-center justify-items-center gap-6 p-4 text-center">
      <Logo className="text-2xl" markClassName="size-10" />
      <div className="grid w-full max-w-md justify-items-center gap-2 rounded-xl border bg-card p-6 shadow-sm">
        <h1 className="font-semibold text-xl">{title}</h1>
        <p className="text-muted-foreground text-sm">{message}</p>
        <div className="mt-4 grid w-full gap-2">{children}</div>
      </div>
    </main>
  );
}

/** A link to an address of the API, which redirects: the router cannot open it. */
export function EntryLink({
  href,
  variant,
  children,
}: {
  href: string;
  variant?: "default" | "outline";
  children: ReactNode;
}) {
  return (
    <a href={href} className={cn(buttonVariants({ variant, size: "lg" }), "h-11 w-full")}>
      {children}
    </a>
  );
}

export function OtherAccountButton() {
  return (
    <SignOutButton variant="outline" size="lg" className="h-11 w-full">
      Entrar con otra cuenta
    </SignOutButton>
  );
}
