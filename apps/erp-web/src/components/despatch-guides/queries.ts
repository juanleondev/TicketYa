import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/components/shell/workspace";
import { parseResponse } from "@/lib/api";

/** The saved drivers, vehicles and carriers, to fill in the guides. */
export function useTransport(enabled = true) {
  const { api } = useWorkspace();
  const drivers = useQuery({
    queryKey: ["drivers"],
    queryFn: async () => (await parseResponse(api.drivers.$get())).drivers,
    enabled,
  });
  const vehicles = useQuery({
    queryKey: ["vehicles"],
    queryFn: async () => (await parseResponse(api.vehicles.$get())).vehicles,
    enabled,
  });
  const carriers = useQuery({
    queryKey: ["carriers"],
    queryFn: async () => (await parseResponse(api.carriers.$get())).carriers,
    enabled,
  });
  return { drivers, vehicles, carriers };
}
