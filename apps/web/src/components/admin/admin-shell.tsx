"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRightIcon, LogOutIcon, MonitorSmartphoneIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef } from "react";
import { toast } from "sonner";
import { Logo } from "@/components/brand/logo";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { adminApi, apiErrorStatus, parseResponse } from "@/lib/api";
import { authClient, signOut, useSession } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import { ErrorState } from "./common";
import { ADMIN_NAV, ERP_DELIVERIES_NAV, HELD_SALES_NAV } from "./nav";
import { useErpDeliverySummary, useHeldSummary } from "./queries";

function FullPageSkeleton() {
  return (
    <div className="mx-auto grid max-w-5xl gap-3 p-6" role="status" aria-label="Cargando">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

/**
 * Activates the user's first organization when the session has none (e.g. a
 * session created before the server picked one). Returns false when the user
 * has no organization yet, i.e. must go through onboarding.
 */
async function activateExistingOrganization(): Promise<boolean> {
  const organizations = await authClient.organization.list();
  const organizationId = organizations.data?.[0]?.id;
  if (!organizationId) return false;
  const active = await authClient.organization.setActive({ organizationId });
  return !active.error;
}

/**
 * Guards the admin panel on the client: no session -> /login; no
 * organization at all or not onboarded -> /onboarding. A session without an
 * active organization reuses the user's existing one, and a 403 with an
 * active organization (not owner/admin) shows the error instead.
 */
export function AdminShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const session = useSession();
  const refetchSession = session.refetch;
  const signedIn = Boolean(session.data);
  const hasActiveOrganization = Boolean(session.data?.session.activeOrganizationId);

  const me = useQuery({
    queryKey: ["admin", "me"],
    queryFn: async () => {
      try {
        return await parseResponse(adminApi.api.v1.admin.me.$get());
      } catch (error) {
        if (apiErrorStatus(error) !== 403 || hasActiveOrganization || !(await activateExistingOrganization())) {
          throw error;
        }
        return parseResponse(adminApi.api.v1.admin.me.$get());
      }
    },
    enabled: signedIn,
    retry: false,
  });

  const erp = useErpDeliverySummary(me.data?.onboarded === true).data;
  const held = useHeldSummary(me.data?.onboarded === true).data;

  // Without a session, the cached error belongs to the one that ended.
  const status = signedIn ? apiErrorStatus(me.error) : undefined;
  const needsOnboarding = (status === 403 && !hasActiveOrganization) || (me.data !== undefined && !me.data.onboarded);

  useEffect(() => {
    if (session.isPending || session.data) return;
    // The session may have ended elsewhere (another tab, expiry): the next account to sign in
    // must not see this one's cached data.
    queryClient.clear();
    router.replace("/login");
  }, [session.isPending, session.data, queryClient, router]);

  // Another tab may have switched accounts without this one seeing the session end.
  const userId = session.data?.user.id;
  const shownUser = useRef(userId);
  useEffect(() => {
    if (!userId || userId === shownUser.current) return;
    if (shownUser.current) queryClient.resetQueries();
    shownUser.current = userId;
  }, [userId, queryClient]);

  useEffect(() => {
    if (signedIn && needsOnboarding) router.replace("/onboarding");
  }, [signedIn, needsOnboarding, router]);

  useEffect(() => {
    if (status !== 401) return;
    // Check the session again: with the ended one still cached, /login would come straight back.
    void refetchSession();
    router.replace("/login");
  }, [status, refetchSession, router]);

  if (session.isPending || !signedIn || me.isPending || needsOnboarding || status === 401) {
    if (signedIn && me.isError && status !== 401 && status !== 403) {
      return (
        <div className="mx-auto max-w-5xl p-6">
          <ErrorState error={me.error} onRetry={() => me.refetch()} />
        </div>
      );
    }
    return <FullPageSkeleton />;
  }
  if (me.isError || !me.data) {
    return (
      <div className="mx-auto max-w-5xl p-6">
        <ErrorState error={me.error} onRetry={() => me.refetch()} />
      </div>
    );
  }

  const profile = me.data;
  const attention = new Map([
    [HELD_SALES_NAV, held?.pending ?? 0],
    [ERP_DELIVERIES_NAV, erp?.attention ?? 0],
  ]);
  const nav = erp?.enabled ? [...ADMIN_NAV, ERP_DELIVERIES_NAV] : ADMIN_NAV;

  async function handleSignOut() {
    const result = await signOut().catch(() => null);
    if (!result || result.error) {
      toast.error("No se pudo cerrar la sesión. Revisa tu conexión e inténtalo de nuevo.");
      return;
    }
    queryClient.clear();
    router.replace("/login");
  }

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[16rem_1fr]">
      <aside className="border-b bg-sidebar text-sidebar-foreground md:sticky md:top-0 md:flex md:h-dvh md:flex-col md:border-r md:border-b-0">
        <div className="flex items-center justify-between gap-2 px-4 py-3 md:block md:px-5 md:pt-6 md:pb-4">
          <div className="flex min-w-0 items-center gap-3 md:block">
            <Link href="/admin" aria-label="TicketYa, inicio del panel">
              <Logo />
            </Link>
            <p className="truncate text-muted-foreground text-xs md:mt-3 md:rounded-md md:bg-muted md:px-2.5 md:py-1.5 md:font-medium md:text-foreground">
              {profile.organizationName}
            </p>
          </div>
          <div className="flex gap-1 md:hidden">
            <Button variant="outline" size="sm" nativeButton={false} render={<Link href="/pos" />}>
              <MonitorSmartphoneIcon /> Caja
            </Button>
            <Button variant="ghost" size="sm" onClick={handleSignOut}>
              <LogOutIcon /> Salir
            </Button>
          </div>
        </div>
        <nav
          aria-label="Administración"
          className="relative flex gap-1 overflow-x-auto px-3 pb-2 md:grid md:gap-0.5 md:overflow-visible md:pb-0"
        >
          {nav.map((item) => {
            const active = item.href === "/admin" ? pathname === "/admin" : pathname.startsWith(item.href);
            const Icon = item.icon;
            const pending = attention.get(item) ?? 0;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2 text-muted-foreground text-sm transition-colors hover:bg-muted hover:text-foreground",
                  active && "bg-sidebar-accent font-medium text-sidebar-accent-foreground hover:bg-sidebar-accent",
                )}
              >
                <Icon className="size-4 shrink-0" aria-hidden />
                {item.label}
                {pending > 0 ? (
                  <Badge variant="destructive" className="ml-auto">
                    {pending}
                    <span className="sr-only"> por revisar</span>
                  </Badge>
                ) : null}
              </Link>
            );
          })}
          {/* The header has no room for it on phones. */}
          {profile.erpUrl ? (
            <a
              href={profile.erpUrl}
              className="flex items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2 text-muted-foreground text-sm transition-colors hover:bg-muted hover:text-foreground md:hidden"
            >
              <ArrowUpRightIcon className="size-4 shrink-0" aria-hidden />
              Ir al ERP
            </a>
          ) : null}
        </nav>
        <div className="mt-auto hidden min-w-0 grid-cols-1 gap-2 border-t p-4 md:grid">
          <Button className="w-full" nativeButton={false} render={<Link href="/pos" />}>
            <MonitorSmartphoneIcon /> Abrir caja
          </Button>
          {profile.erpUrl ? (
            <a href={profile.erpUrl} className={cn(buttonVariants({ variant: "outline" }), "w-full")}>
              <ArrowUpRightIcon aria-hidden /> Ir al ERP
            </a>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate text-muted-foreground text-xs" title={profile.user.email}>
              {profile.user.email}
            </p>
            <Button variant="ghost" size="sm" onClick={handleSignOut}>
              <LogOutIcon /> Salir
            </Button>
          </div>
        </div>
      </aside>
      <main className="min-w-0 p-4 md:p-8 lg:p-10">
        <div className="mx-auto max-w-6xl">{children}</div>
      </main>
    </div>
  );
}
