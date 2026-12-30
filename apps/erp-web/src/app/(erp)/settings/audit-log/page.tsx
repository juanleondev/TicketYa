import type { Metadata } from "next";
import { PageHeader } from "@/components/common";
import { AuditLogList } from "@/components/settings/audit-log-list";

export const metadata: Metadata = { title: "Historial de cambios" };

export default function AuditLogPage() {
  return (
    <>
      <PageHeader title="Historial de cambios" description="Quién registró, cambió o eliminó cada dato, y cuándo." />
      <AuditLogList />
    </>
  );
}
