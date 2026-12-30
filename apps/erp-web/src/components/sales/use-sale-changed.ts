import { useQueryClient } from "@tanstack/react-query";
import type { RegisterSale } from "@ticketya/erp-api/schemas/register-sales";
import { refreshStock } from "@/components/inventory/refresh-stock";

/** After a write on a sale: it may have moved stock and issued a document. */
export function useSaleChanged() {
  const queryClient = useQueryClient();
  const refreshOthers = () => {
    refreshStock(queryClient);
    for (const key of ["stock", "register-sales-waiting", "register-sale-differences-notice", "document-movements"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };
  return {
    /** With the sale that the write answered. */
    async show(sale: RegisterSale) {
      // One that was already on its way would bring back the sale as it was.
      await queryClient.cancelQueries({ queryKey: ["register-sale", sale.id] });
      queryClient.setQueryData(["register-sale", sale.id], sale);
      refreshOthers();
    },
    /** When the write failed, and nobody knows how the sale is now. */
    refresh(saleId: string) {
      void queryClient.invalidateQueries({ queryKey: ["register-sale", saleId] });
      refreshOthers();
    },
  };
}
