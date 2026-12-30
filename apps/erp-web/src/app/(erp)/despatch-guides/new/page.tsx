import type { Metadata } from "next";
import { NewGuide } from "@/components/despatch-guides/new-guide";

export const metadata: Metadata = { title: "Emitir guía" };

export default function NewGuidePage() {
  return <NewGuide />;
}
