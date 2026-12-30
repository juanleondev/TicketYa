import { useQueryClient } from "@tanstack/react-query";
import type { RegisterSale } from "@ticketya/erp-api/schemas/register-sales";

/** After a write that answers the sale: shows it, and makes the lists ask again. */
export function useSaleChanged() {
  const queryClient = useQueryClient();
  return (sale: RegisterSale) => {
    queryClient.setQueryData(["register-sale", sale.id], sale);
    for (const key of ["list", "register-sales-waiting", "document-movements"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };
}
