"use client";

import {
  History,
  LoaderCircle,
  Lock,
  MonitorSmartphone,
  ShieldAlert,
  ShoppingCart,
  UserRound,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect } from "react";
import { LogoMark } from "@/components/brand/logo";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { useDeviceRegistration } from "@/lib/device";
import { forgetNames } from "@/lib/pos/customer-name";
import {
  useBootstrap,
  useDeactivated,
  useOnline,
  useOwnRejectedCount,
  useSyncScheduler,
  useSyncState,
  useUnsent,
} from "@/lib/pos/hooks";
import { runSync } from "@/lib/pos/sync-engine";
import { unsentTotal } from "@/lib/pos/unsent";
import { cn } from "@/lib/utils";
import { OtherRegisterNotice } from "./other-register-notice";
import { PosSessionProvider, usePosSession } from "./pos-context";
import { PrintProvider } from "./print-provider";
import { SaleDocumentsProvider } from "./sale-documents";
import { ServiceWorkerRegistration } from "./service-worker";
import { SyncIndicator } from "./sync-indicator";

/**
 * Gate of every /pos screen: the browser must be activated as a register
 * (device token in Dexie) and have bootstrap data. After the first
 * bootstrap everything below works from Dexie, without network.
 */
export function PosShell({ children }: { children: ReactNode }) {
  const device = useDeviceRegistration();
  return (
    <>
      <ServiceWorkerRegistration />
      {device === undefined ? (
        <CenteredScreen>
          <LoaderCircle className="size-8 animate-spin text-muted-foreground" aria-label="Cargando" />
        </CenteredScreen>
      ) : device === null ? (
        <UnregisteredScreen />
      ) : (
        // Re-activation (new token or register) restarts the sync state.
        <RegisteredPos key={`${device.registerId}:${device.activatedAt}`}>{children}</RegisteredPos>
      )}
    </>
  );
}

function RegisteredPos({ children }: { children: ReactNode }) {
  useSyncScheduler();
  useEffect(forgetNames, []);
  const bootstrap = useBootstrap();
  const sync = useSyncState();
  const deactivated = useDeactivated();

  if (bootstrap === undefined || deactivated === undefined) {
    return (
      <CenteredScreen>
        <LoaderCircle className="size-8 animate-spin text-muted-foreground" aria-label="Cargando" />
      </CenteredScreen>
    );
  }
  if (bootstrap === null && deactivated) return <DeactivatedScreen />;
  if (bootstrap === null) return sync.unauthorized ? <UnauthorizedScreen /> : <PreparingScreen />;

  // A rejected token only stops syncing: the seller, the cart in progress and
  // issuing notes (Dexie only) keep working, and the notes wait in the outbox.
  return (
    <PosSessionProvider>
      <PrintProvider>
        <SaleDocumentsProvider>
          <div className="flex min-h-dvh flex-col">
            <PosHeader businessName={bootstrap.settings.businessName} registerName={bootstrap.register.name} />
            {sync.unauthorized && !deactivated && <UnauthorizedBanner />}
            <PosContent deactivated={deactivated}>{children}</PosContent>
          </div>
        </SaleDocumentsProvider>
      </PrintProvider>
    </PosSessionProvider>
  );
}

function PosHeader({ businessName, registerName }: { businessName: string; registerName: string }) {
  const pathname = usePathname();
  const { seller, lock } = usePosSession();
  const links = [
    { href: "/pos", label: "Vender", icon: ShoppingCart },
    { href: "/pos/history", label: "Historial", icon: History },
    { href: "/pos/cash", label: "Caja", icon: Wallet },
  ] as const;

  return (
    <header className="sticky top-0 z-30 border-b bg-card/95 backdrop-blur supports-backdrop-filter:bg-card/80">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <LogoMark className="size-9" />
          <div className="min-w-0">
            <p className="truncate font-semibold leading-tight">{businessName}</p>
            <p className="truncate text-muted-foreground text-xs">{registerName}</p>
          </div>
        </div>
        <nav aria-label="Caja" className="flex gap-1">
          {links.map(({ href, label, icon: Icon }) => {
            const active = pathname === href;
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  buttonVariants({ variant: active ? "secondary" : "ghost" }),
                  "h-11 px-4 text-base",
                  active && "font-semibold",
                )}
              >
                <Icon className="size-5" aria-hidden />
                {label}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <SyncIndicator />
          {seller && (
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium text-sm">
                <UserRound className="size-4 text-muted-foreground" aria-hidden />
                {seller.name}
              </span>
              <Button variant="outline" className="h-11 px-3" onClick={lock}>
                <Lock aria-hidden />
                Cambiar vendedor
              </Button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

function CenteredScreen({ children }: { children: ReactNode }) {
  return <main className="flex min-h-dvh flex-col items-center justify-center gap-6 p-6 text-center">{children}</main>;
}

function UnregisteredScreen() {
  return (
    <CenteredScreen>
      <span className="flex size-20 items-center justify-center rounded-full bg-secondary text-primary">
        <MonitorSmartphone className="size-10" aria-hidden />
      </span>
      <div className="max-w-md space-y-2">
        <h1 className="font-semibold text-2xl">Este dispositivo no está registrado como caja</h1>
        <p className="text-muted-foreground">
          Un administrador debe activarlo desde <strong>Cajas</strong> en el panel de administración, con la opción
          «Activar este dispositivo». Luego podrás vender aquí, incluso sin internet.
        </p>
      </div>
      <Link href="/admin/registers" className={cn(buttonVariants({ size: "lg" }), "h-12 px-6 text-base")}>
        Ir a Cajas
      </Link>
    </CenteredScreen>
  );
}

function UnauthorizedScreen() {
  return (
    <CenteredScreen>
      <span className="flex size-20 items-center justify-center rounded-full bg-destructive/10 text-destructive">
        <ShieldAlert className="size-10" aria-hidden />
      </span>
      <div className="max-w-md space-y-2">
        <h1 className="font-semibold text-2xl">Este dispositivo ya no está autorizado</h1>
        <p className="text-muted-foreground">
          La caja se activó en otro dispositivo. Pide a un administrador que la active de nuevo en este equipo. Las
          notas pendientes se guardan y se enviarán al reactivarla.
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-3">
        <Link href="/admin/registers" className={cn(buttonVariants({ size: "lg" }), "h-12 px-6 text-base")}>
          Ir a Cajas
        </Link>
        <Button variant="outline" className="h-12 px-6 text-base" onClick={() => void runSync()}>
          Reintentar
        </Button>
      </div>
    </CenteredScreen>
  );
}

/**
 * The page, or the deactivated screen once an admin turned the register off. A sale already in the
 * cart can be finished (the customer may have paid): the page then stays mounted under the notice,
 * so an open payment and its photo are kept. History and cash stay readable.
 */
function PosContent({ deactivated, children }: { deactivated: boolean; children: ReactNode }) {
  const pathname = usePathname();
  const { cart } = usePosSession();
  if (deactivated && pathname === "/pos" && cart.items.length === 0) return <DeactivatedScreen />;
  return (
    <>
      {deactivated && (
        <Alert className="rounded-none border-x-0 border-t-0 bg-warning/15 text-warning">
          <ShieldAlert aria-hidden />
          <AlertTitle>Esta caja está desactivada</AlertTitle>
          <AlertDescription className="text-warning">
            {pathname === "/pos"
              ? "Termina esta venta. Después no podrás hacer otra hasta que un administrador la reactive."
              : "Puedes revisar lo registrado, pero no vender hasta que un administrador la reactive."}
          </AlertDescription>
        </Alert>
      )}
      {children}
    </>
  );
}

function DeactivatedScreen() {
  const { running, unauthorized } = useSyncState();
  const unsent = useUnsent();
  const pending = unsent && unsentTotal(unsent);
  const rejected = useOwnRejectedCount();

  return (
    <CenteredScreen>
      <span className="flex size-20 items-center justify-center rounded-full bg-warning/15 text-warning">
        <ShieldAlert className="size-10" aria-hidden />
      </span>
      <div className="max-w-md space-y-2">
        <h1 className="font-semibold text-2xl">Esta caja está desactivada</h1>
        {pending ? (
          <p>
            Por enviar: {pending}. Están guardados aquí y se enviarán{" "}
            {unauthorized
              ? "cuando un administrador vuelva a activar la caja en este equipo."
              : "cuando haya conexión."}
          </p>
        ) : null}
        {rejected ? (
          <p className="text-destructive">Rechazados: {rejected}. Revísalos en Historial y en Caja.</p>
        ) : null}
        {pending === 0 && rejected === 0 ? <p>Todas sus ventas y movimientos ya se enviaron.</p> : null}
        <OtherRegisterNotice className="text-left" />
        <p className="text-muted-foreground">
          {unauthorized
            ? "La caja se activó en otro equipo. Para usarla aquí, un administrador debe activarla de nuevo en este."
            : "Para volver a vender, un administrador debe reactivarla desde Cajas."}
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-3">
        <Link href="/admin/registers" className={cn(buttonVariants({ size: "lg" }), "h-12 px-6 text-base")}>
          Ir a Cajas
        </Link>
        <Button variant="outline" className="h-12 px-6 text-base" disabled={running} onClick={() => void runSync()}>
          Reintentar
        </Button>
      </div>
    </CenteredScreen>
  );
}

function UnauthorizedBanner() {
  return (
    <Alert variant="destructive" className="rounded-none border-x-0 border-t-0">
      <ShieldAlert aria-hidden />
      <AlertTitle>Este dispositivo ya no está autorizado para sincronizar</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span>
          Puedes seguir vendiendo: las notas se guardan aquí y se enviarán cuando un administrador vuelva a activar la
          caja en este equipo. Si la caja ya se usa en otro equipo, no vendas aquí: repetirías sus números.
        </span>
        <span className="flex gap-2">
          <Link href="/admin/registers" className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
            Ir a Cajas
          </Link>
          <Button variant="outline" size="sm" onClick={() => void runSync()}>
            Reintentar
          </Button>
        </span>
      </AlertDescription>
    </Alert>
  );
}

/** First run on this device: the bootstrap and catalog must be downloaded once. */
function PreparingScreen() {
  const online = useOnline();
  const { running, lastError } = useSyncState();

  return (
    <CenteredScreen>
      <LogoMark className="size-14" />
      <h1 className="font-semibold text-2xl">Preparando la caja</h1>
      {!online ? (
        <Alert className="max-w-md text-left">
          <AlertTitle>Sin conexión</AlertTitle>
          <AlertDescription>
            La primera vez se necesita internet para descargar los datos del negocio y el catálogo. Después la caja
            funciona sin conexión.
          </AlertDescription>
        </Alert>
      ) : lastError && !running ? (
        <Alert variant="destructive" className="max-w-md text-left">
          <AlertTitle>No se pudo descargar la información</AlertTitle>
          <AlertDescription>{lastError}</AlertDescription>
        </Alert>
      ) : (
        <p className="flex items-center gap-2 text-muted-foreground">
          <LoaderCircle className="size-5 animate-spin" aria-hidden />
          Descargando datos del negocio y catálogo…
        </p>
      )}
      <Button
        variant="outline"
        className="h-12 px-6 text-base"
        disabled={running || !online}
        onClick={() => void runSync()}
      >
        Reintentar
      </Button>
    </CenteredScreen>
  );
}
