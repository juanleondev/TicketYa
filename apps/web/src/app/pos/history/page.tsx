import type { Metadata } from "next";
import { Suspense } from "react";
import { HistoryList } from "@/components/pos/history-list";

export const metadata: Metadata = {
  title: "Historial · TicketYa",
};

export default function PosHistoryPage() {
  // `useSearchParams` needs a Suspense boundary on statically rendered pages.
  return (
    <Suspense>
      <HistoryList />
    </Suspense>
  );
}
