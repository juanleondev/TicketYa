import Link from "next/link";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="font-semibold text-3xl">TicketYa</h1>
      <Link href="/pos" className="rounded-lg bg-primary px-4 py-3 text-center text-primary-foreground">
        Abrir caja
      </Link>
      <Link href="/admin" className="rounded-lg border px-4 py-3 text-center">
        Panel de administración
      </Link>
    </main>
  );
}
