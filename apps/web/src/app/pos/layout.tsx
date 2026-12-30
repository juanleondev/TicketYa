import type { Metadata } from "next";
import type { ReactNode } from "react";
import { PosShell } from "@/components/pos/pos-shell";
import "@/components/pos/print-area.css";
import "./print.css";

export const metadata: Metadata = {
  title: "Caja · TicketYa",
};

export default function PosLayout({ children }: { children: ReactNode }) {
  return <PosShell>{children}</PosShell>;
}
