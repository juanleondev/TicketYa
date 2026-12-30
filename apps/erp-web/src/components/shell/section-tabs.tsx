"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/** The screens of a section of the menu. The one of a longer path wins: `/sales/registers` over `/sales`. */
export function SectionTabs({
  label,
  tabs,
}: {
  label: string;
  tabs: readonly { readonly href: string; readonly label: string }[];
}) {
  const pathname = usePathname();
  const active = tabs
    .filter(({ href }) => pathname === href || pathname.startsWith(`${href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
  return (
    <nav aria-label={label} className="mb-6 flex gap-1 overflow-x-auto border-b">
      {tabs.map((tab) => (
        <Link
          key={tab.href}
          href={tab.href}
          aria-current={tab === active ? "page" : undefined}
          className={cn(
            "flex h-11 items-center whitespace-nowrap border-transparent border-b-2 px-3 text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50",
            tab === active && "border-primary font-medium text-primary",
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
