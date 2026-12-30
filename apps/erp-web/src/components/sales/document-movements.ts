import { queryOptions } from "@tanstack/react-query";
import { type Api, parseResponse } from "@/lib/api";
import { fetchAllRows } from "@/lib/list";

/** What a document moved in the stock. Nothing when its goods left with something else, such as the sale of a register. */
export const documentMovementsQuery = (api: Api, id: string) =>
  queryOptions({
    queryKey: ["document-movements", id],
    queryFn: () =>
      fetchAllRows(
        async (page) => {
          const { movements, total } = await parseResponse(
            api.stock.movements.$get({ query: { ...page, sourceId: id } }),
          );
          return { rows: movements, total };
        },
        (movement) => movement.id,
        {},
      ),
  });
