"use client";

import { useQuery } from "@tanstack/react-query";
import { adminApi, parseResponse } from "@/lib/api";

export function useSellers() {
  return useQuery({
    queryKey: ["admin", "sellers"],
    queryFn: () => parseResponse(adminApi.api.v1.admin.sellers.$get()),
  });
}

export function useRegisters() {
  return useQuery({
    queryKey: ["admin", "registers"],
    queryFn: () => parseResponse(adminApi.api.v1.admin.registers.$get()),
  });
}
