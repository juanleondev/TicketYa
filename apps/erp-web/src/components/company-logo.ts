"use client";

import { queryOptions } from "@tanstack/react-query";
import { type Api, parseResponse } from "@/lib/api";
import { readDataUrl } from "@/lib/files";

/** The logo as a data URL. Through the API client, not as the address of the image: it belongs to the session of the screen. */
export const logoQuery = (api: Api, logoId: string | null) =>
  queryOptions({
    queryKey: ["logo", logoId],
    enabled: logoId !== null,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => {
      const response = await api.company.logo.$get();
      if (!response.ok) await parseResponse(response);
      return readDataUrl(await response.blob());
    },
  });
