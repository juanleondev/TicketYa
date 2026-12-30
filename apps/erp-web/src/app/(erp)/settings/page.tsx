import type { Metadata } from "next";
import { ComingSoon } from "@/components/common";

export const metadata: Metadata = { title: "Configuración" };

export default function SettingsPage() {
  return <ComingSoon title="Configuración" description="Empresa, sucursales, almacenes, series y usuarios." />;
}
