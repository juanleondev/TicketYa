import type { Metadata } from "next";
import { PageHeader } from "@/components/common";
import { SettingsMenu } from "@/components/settings/settings-menu";

export const metadata: Metadata = { title: "Configuración" };

export default function SettingsPage() {
  return (
    <>
      <PageHeader title="Configuración" description="Empresa, sucursales, almacenes, series y usuarios." />
      <SettingsMenu />
    </>
  );
}
