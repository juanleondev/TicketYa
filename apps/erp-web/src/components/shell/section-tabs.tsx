"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/** The screens of a section of the menu. */
export function SectionTabs({ label, tabs }: { label: string; tabs: readonly { href: string; label: string }[] }) {
  const pathname = usePathname();
  // The longest one: the first screen of a section may be the start of the address of the others.
  const [active] = tabs
    .map(({ href }) => href)
    .filter((href) => pathname === href || pathname.startsWith(`${href}/`))
    .sort((a, b) => b.length - a.length);
  return (
    <nav aria-label={label} className="mb-6 flex gap-1 overflow-x-auto border-b print:hidden">
      {tabs.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          aria-current={href === active ? "page" : undefined}
          className={cn(
            "flex h-11 items-center whitespace-nowrap border-transparent border-b-2 px-3 text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50",
            href === active && "border-primary font-medium text-primary",
          )}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
