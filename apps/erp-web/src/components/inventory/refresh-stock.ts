import type { QueryClient } from "@tanstack/react-query";

/** After something moved stock: the lists, the kardex and what the search says there is. */
export function refreshStock(client: QueryClient) {
  client.removeQueries({ queryKey: ["list"], type: "inactive" });
  for (const key of ["list", "product-stock", "product-search", "transfer"]) {
    client.invalidateQueries({ queryKey: [key] });
  }
}
