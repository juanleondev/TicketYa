import type { QueryClient } from "@tanstack/react-query";
import type { SendTransferResponse } from "@ticketya/erp-api/schemas/stock-transfers";

/** After something moved stock: the lists, the kardex and what the search says there is. */
export function refreshStock(client: QueryClient) {
  client.removeQueries({ queryKey: ["list"], type: "inactive" });
  for (const key of ["list", "product-stock", "product-search", "transfer", "despatch-guide"]) {
    client.invalidateQueries({ queryKey: [key] });
  }
}

export type Shortage = SendTransferResponse["shortages"][number];

/** Where the form leaves what the transfer took below zero, for its page to say it. */
export const shortagesKey = (transferId: string) => ["transfer-shortages", transferId];
