"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOutIcon, MonitorSmartphoneIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { adminApi, apiErrorStatus, parseResponse } from "@/lib/api";
import { authClient, signOut, useSession } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import { ErrorState } from "./common";
import { ADMIN_NAV } from "./nav";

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

  const status = apiErrorStatus(me.error);
  const needsOnboarding = (status === 403 && !hasActiveOrganization) || (me.data !== undefined && !me.data.onboarded);

  useEffect(() => {
    if (!session.isPending && !session.data) router.replace("/login");
  }, [session.isPending, session.data, router]);

  useEffect(() => {
    if (signedIn && needsOnboarding) router.replace("/onboarding");
  }, [signedIn, needsOnboarding, router]);

  useEffect(() => {
    if (status === 401) router.replace("/login");
  }, [status, router]);

  if (session.isPending || !signedIn || me.isPending || needsOnboarding || status === 401) {
    if (me.isError && status !== 401 && status !== 403) {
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

  async function handleSignOut() {
    await signOut();
    queryClient.clear();
    router.replace("/login");
  }

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[15rem_1fr]">
      <aside className="border-b bg-card md:sticky md:top-0 md:h-dvh md:border-r md:border-b-0">
        <div className="flex items-center justify-between gap-2 px-4 py-3 md:block md:py-5">
          <div className="min-w-0">
            <p className="font-semibold">TicketYa</p>
            <p className="truncate text-muted-foreground text-xs">{profile.organizationName}</p>
          </div>
          <div className="flex gap-1 md:mt-3">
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
          className="flex gap-1 overflow-x-auto px-2 pb-2 md:grid md:gap-0.5 md:overflow-visible"
        >
          {ADMIN_NAV.map((item) => {
            const active = item.href === "/admin" ? pathname === "/admin" : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "whitespace-nowrap rounded-lg px-3 py-2 text-sm hover:bg-muted",
                  active && "bg-muted font-medium text-foreground",
                )}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
        <p className="hidden px-4 py-3 text-muted-foreground text-xs md:block">{profile.user.email}</p>
      </aside>
      <main className="min-w-0 p-4 md:p-8">{children}</main>
    </div>
  );
}
