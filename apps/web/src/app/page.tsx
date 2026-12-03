import { ArrowRightIcon, LayoutDashboardIcon, MonitorSmartphoneIcon } from "lucide-react";
import Link from "next/link";
import { BrandedScreen } from "@/components/brand/branded-screen";

const ENTRIES = [
  {
    href: "/pos",
    title: "Abrir caja",
    description: "Vende, cobra e imprime notas de venta.",
    icon: MonitorSmartphoneIcon,
    primary: true,
  },
  {
    href: "/admin",
    title: "Panel de administración",
    description: "Catálogo, cajas, equipo y exportaciones.",
    icon: LayoutDashboardIcon,
    primary: false,
  },
] as const;

export default function HomePage() {
  return (
    <BrandedScreen>
      <h1 className="sr-only">TicketYa</h1>
      <ul className="grid gap-3">
        {ENTRIES.map(({ href, title, description, icon: Icon, primary }) => (
          <li key={href}>
            <Link
              href={href}
              className={
                primary
                  ? "group flex items-center gap-4 rounded-xl bg-primary p-4 text-primary-foreground shadow-primary/20 shadow-lg transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                  : "group flex items-center gap-4 rounded-xl border bg-card p-4 transition-colors hover:border-primary/40 hover:bg-secondary focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              }
            >
              <span
                className={
                  primary
                    ? "flex size-11 shrink-0 items-center justify-center rounded-lg bg-primary-foreground/15"
                    : "flex size-11 shrink-0 items-center justify-center rounded-lg bg-secondary text-primary"
                }
              >
                <Icon className="size-5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold text-base">{title}</span>
                <span className={primary ? "text-primary-foreground/80 text-sm" : "text-muted-foreground text-sm"}>
                  {description}
                </span>
              </span>
              <ArrowRightIcon
                className="size-5 shrink-0 transition-transform group-hover:translate-x-0.5"
                aria-hidden
              />
            </Link>
          </li>
        ))}
      </ul>
    </BrandedScreen>
  );
}
