import type { Metadata } from "next";
import { EntryLink, EntryScreen, OtherAccountButton } from "@/components/entry-screen";
import { SIGN_IN_URL, TICKETYA_URL } from "@/lib/sign-in";

export const metadata: Metadata = { title: "Entrar" };

/** Where a refused sign-in ends. `error` comes from both APIs (`routes/auth.ts` and `routes/erp.ts`). */
export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { error } = await searchParams;
  if (error === "no-erp") {
    return (
      <EntryScreen
        title="Tu negocio no tiene el ERP"
        message="Tu cuenta de TicketYa funciona, pero ninguno de tus negocios tiene el ERP activado."
      >
        <EntryLink href={TICKETYA_URL}>Ir a TicketYa</EntryLink>
        <OtherAccountButton />
      </EntryScreen>
    );
  }
  if (error === "expired" || error === "unavailable") {
    return (
      <EntryScreen
        title="No pudimos completar tu ingreso"
        message={
          error === "expired"
            ? "Vuelve a entrar. Si te sigue pasando, revisa que tu navegador acepte cookies de esta página."
            : "No pudimos conectarnos con TicketYa. Espera un momento y vuelve a entrar."
        }
      >
        <EntryLink href={SIGN_IN_URL}>Volver a entrar</EntryLink>
      </EntryScreen>
    );
  }
  return (
    <EntryScreen title="Entra al ERP" message="Usa la misma cuenta que en TicketYa.">
      <EntryLink href={SIGN_IN_URL}>Entrar</EntryLink>
    </EntryScreen>
  );
}
