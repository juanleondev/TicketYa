import type { Metadata } from "next";
import { PageHeader } from "@/components/common";
import { AttentionList } from "@/components/sunat/attention-list";

export const metadata: Metadata = { title: "Comprobantes por revisar" };

export default function AttentionPage() {
  return (
    <>
      <PageHeader
        title="Comprobantes por revisar"
        description="Los que SUNAT todavía no acepta, del más urgente al menos urgente."
      />
      <AttentionList />
    </>
  );
}
