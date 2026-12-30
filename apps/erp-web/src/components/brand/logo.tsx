import { cn } from "@/lib/utils";

/** Brand mark: a sale note on an indigo tile with the mint "ya" dot. Mirrors public/icon.svg. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 512 512" aria-hidden="true" className={cn("size-8 shrink-0", className)}>
      <rect width="512" height="512" rx="112" className="fill-primary" />
      <path
        d="M152 112h208a16 16 0 0 1 16 16v272l-34-22-34 22-34-22-34 22-34-22-34 22-34-22-16 10V128a16 16 0 0 1 16-16z"
        className="fill-primary-foreground"
      />
      <path d="M188 176h136M188 224h136M188 272h88" className="stroke-primary" strokeWidth="24" strokeLinecap="round" />
      <circle cx="318" cy="316" r="28" className="fill-brand-mint" />
    </svg>
  );
}

/** Mark + "TicketYa" wordmark, where "Ya" takes the brand color. */
export function Logo({ className, markClassName }: { className?: string; markClassName?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 font-semibold text-lg tracking-tight", className)}>
      <LogoMark className={markClassName} />
      <span>
        Ticket<span className="text-primary">Ya</span>
      </span>
    </span>
  );
}
