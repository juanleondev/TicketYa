import type { Metadata } from "next";
import { CashPage } from "@/components/pos/cash-screen";

export const metadata: Metadata = {
  title: "Movimientos de caja · TicketYa",
};

export default function PosCashPage() {
  return <CashPage />;
}
