import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="font-semibold text-3xl">TicketYa</h1>
      <p className="text-muted-foreground">Notas de venta para tu tienda, también sin conexión.</p>
      <Link href="/pos" className={cn(buttonVariants({ size: "lg" }), "h-12 text-base")}>
        Abrir caja
      </Link>
      <Link href="/admin" className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-12 text-base")}>
        Panel de administración
      </Link>
    </main>
  );
}
