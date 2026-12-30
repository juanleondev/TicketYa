"use client";

import { branchScope } from "@ticketya/erp-api/session";
import { Building2Icon, LogOutIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useRef } from "react";
import { Logo } from "@/components/brand/logo";
import { SignOutButton } from "@/components/sign-out-button";
import { AttentionBanner } from "@/components/sunat/attention-banner";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ALL_BRANCHES, NO_BRANCH } from "@/lib/branches";
import { SIGN_IN_URL } from "@/lib/sign-in";
import { cn } from "@/lib/utils";
import { ERP_NAV } from "./nav";
import { useWorkspace, WorkspaceProvider } from "./workspace";

export function ErpShell({ children }: { children: ReactNode }) {
  return (
    <WorkspaceProvider>
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-card focus:px-3 focus:py-2 focus:shadow-sm"
      >
        Ir al contenido
      </a>
      <div className="min-h-dvh lg:grid lg:grid-cols-[15rem_1fr] print:block">
        <Sidebar />
        {/* `clip`, not `hidden`: the header stays sticky while wide tables scroll on their own. */}
        <div className="min-w-0 overflow-x-clip">
          <div className="sticky top-0 z-30 bg-card print:hidden">
            <SignedOutNotice />
            <WorkspaceBar />
          </div>
          <AttentionBanner />
          <main id="content" tabIndex={-1} className="p-4 outline-none md:p-6 lg:p-8 print:p-0">
            <PrintedWorkspace />
            <div className="mx-auto max-w-7xl">{children}</div>
          </main>
        </div>
      </div>
    </WorkspaceProvider>
  );
}

function Sidebar() {
  const pathname = usePathname();
  const { session } = useWorkspace();
  const nav = useRef<HTMLElement>(null);
  // On tablets the menu scrolls sideways: keep the current section in sight.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it moves when the path changes.
  useEffect(() => {
    nav.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pathname]);
  return (
    <aside className="border-b print:hidden bg-sidebar text-sidebar-foreground lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:border-r lg:border-b-0">
      <div className="flex items-center justify-between gap-3 px-4 py-3 lg:px-5 lg:pt-6 lg:pb-4">
        <Link href="/sales" aria-label="TicketYa ERP, inicio" className="flex items-center gap-2">
          <Logo />
          <span className="rounded-md bg-secondary px-1.5 py-0.5 font-medium text-secondary-foreground text-xs">
            ERP
          </span>
        </Link>
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 lg:hidden">
          <p className="truncate text-muted-foreground text-xs">{session.user.name}</p>
          <SignOutButton variant="ghost" className="h-11">
            <LogOutIcon /> Salir
          </SignOutButton>
        </div>
      </div>
      <nav
        ref={nav}
        aria-label="Menú principal"
        className="flex gap-1 overflow-x-auto px-3 pb-2 lg:grid lg:gap-0.5 lg:overflow-visible lg:pb-0"
      >
        {ERP_NAV.map(({ href, label, icon: Icon }) => {
          const active = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex h-11 items-center gap-2.5 whitespace-nowrap rounded-lg px-3 text-muted-foreground text-sm outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 lg:h-9",
                active && "bg-sidebar-accent font-medium text-sidebar-accent-foreground hover:bg-sidebar-accent",
              )}
            >
              <Icon className="size-4 shrink-0" aria-hidden />
              {label}
            </Link>
          );
        })}
      </nav>
      <div className="mt-auto hidden flex-wrap items-center gap-2 border-t p-4 lg:flex">
        <p className="min-w-0 flex-1 truncate text-muted-foreground text-xs" title={session.user.name}>
          {session.user.name}
        </p>
        <SignOutButton variant="ghost" size="sm">
          <LogOutIcon /> Salir
        </SignOutButton>
      </div>
    </aside>
  );
}

function SignedOutNotice() {
  if (!useWorkspace().signedOut) return null;
  return (
    <p role="alert" className="border-b bg-destructive/10 px-4 py-2 text-destructive text-sm md:px-6 lg:px-8">
      Tu sesión terminó.{" "}
      {/* In another tab: this one keeps what was typed, and notices the new session when it is back. */}
      <a href={SIGN_IN_URL} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-3">
        Inicia sesión de nuevo
      </a>{" "}
      para guardar tus cambios.
    </p>
  );
}

/** Company and branch, always in sight: every document is issued for them. */
function WorkspaceBar() {
  const { company } = useWorkspace();
  return (
    <header className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-4 py-2 md:px-6 lg:px-8">
      <div className="flex min-w-0 items-center gap-2.5">
        <Building2Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        {company ? (
          <p className="flex min-w-0 gap-2 text-sm">
            <span className="truncate font-medium">{company.legalName}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">RUC {company.ruc}</span>
          </p>
        ) : (
          <p className="text-sm text-warning">Todavía no registras los datos de tu empresa.</p>
        )}
      </div>
      <BranchPicker />
    </header>
  );
}

/** On paper, instead of the bar and the menu. */
function PrintedWorkspace() {
  const { company, branches, branch, allBranches } = useWorkspace();
  const place = allBranches ? ALL_BRANCHES.name : branch && `Sucursal: ${branch.name}`;
  return (
    <div className="mb-6 hidden border-b pb-4 text-sm print:block">
      <p className="font-semibold text-base">{company?.legalName}</p>
      {company ? <p className="tabular-nums">RUC {company.ruc}</p> : null}
      {branches.length > 1 && place ? <p>{place}</p> : null}
    </div>
  );
}

function BranchPicker() {
  const { company, session, branches, branch, closedBranch, seesAll, allBranches, selectBranch } = useWorkspace();
  if (company && branches.length === 0 && branchScope(session).read !== "all") {
    return (
      <p role="alert" className="text-sm text-warning">
        {NO_BRANCH}
      </p>
    );
  }
  if (!branch && !closedBranch && !allBranches) return null;
  if (branch && branches.length === 1) {
    return (
      <p className="text-sm">
        <span className="text-muted-foreground">Sucursal: </span>
        <span className="font-medium">{branch.name}</span>
      </p>
    );
  }
  const notice = closedBranch ? (
    <p role="alert" className="text-sm text-warning">
      {closedBranch.id === ALL_BRANCHES.id
        ? "Elige en qué sucursal trabajas."
        : `${closedBranch.name} ya no está disponible.`}
    </p>
  ) : null;
  if (branches.length === 0) return notice;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {notice}
      {allBranches ? <span className="text-muted-foreground">Solo consulta</span> : null}
      <label htmlFor="branch" className="text-muted-foreground">
        Sucursal
      </label>
      <NativeSelect
        id="branch"
        value={allBranches ? ALL_BRANCHES.id : (branch?.id ?? "")}
        onChange={(event) => {
          const selected = [ALL_BRANCHES, ...branches].find(({ id }) => id === event.target.value);
          if (selected) selectBranch(selected);
        }}
      >
        {branch || allBranches ? null : (
          <NativeSelectOption value="" disabled>
            Elige una
          </NativeSelectOption>
        )}
        {seesAll ? <NativeSelectOption value={ALL_BRANCHES.id}>{ALL_BRANCHES.name}</NativeSelectOption> : null}
        {branches.map(({ id, name }) => (
          <NativeSelectOption key={id} value={id}>
            {name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}
