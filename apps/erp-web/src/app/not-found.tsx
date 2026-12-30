import Link from "next/link";
import { Logo } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-content-center justify-items-center gap-4 p-6 text-center">
      <Logo />
      <h1 className="font-semibold text-xl">Esta página no existe</h1>
      <Button nativeButton={false} render={<Link href="/" />}>
        Ir al inicio
      </Button>
    </main>
  );
}
