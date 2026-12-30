"use client";

import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/components/shell/workspace";
import { parseResponse } from "@/lib/api";

export const USER_NAMES = ["user-names"];

/** The people of the business, by their id. Empty while TicketYa does not answer: nothing waits for it. */
export function useUserNames(): Readonly<Record<string, string>> {
  const { api } = useWorkspace();
  const { data } = useQuery({
    queryKey: USER_NAMES,
    queryFn: async () => {
      const { users } = await parseResponse(api.users.names.$get());
      return Object.fromEntries(users.map(({ id, name }) => [id, name]));
    },
    staleTime: 5 * 60_000,
  });
  return data ?? NOBODY;
}
const NOBODY = {};

/** Someone who left the business has no name any more. */
export const nameOfUser = (names: Readonly<Record<string, string>>, id: string | null) =>
  id === null ? "Sistema" : (names[id] ?? "—");
