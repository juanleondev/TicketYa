import type { Metadata } from "next";
import { CompanionApp } from "@/components/companion/companion-app";

export const metadata: Metadata = {
  title: "Celular vinculado · TicketYa",
};

export default function CompanionPage() {
  return <CompanionApp />;
}
