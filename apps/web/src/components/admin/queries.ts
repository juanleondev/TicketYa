"use client";

import { useQuery } from "@tanstack/react-query";
import type { CashMovementDirection, CashMovementReason, CashMovementStatus } from "@ticketya/shared";
import { adminApi, parseResponse } from "@/lib/api";

export function useSellers() {
  return useQuery({
    queryKey: ["admin", "sellers"],
    queryFn: () => parseResponse(adminApi.api.v1.admin.sellers.$get()),
  });
}

export function useSettings() {
  return useQuery({
    queryKey: ["admin", "settings"],
    queryFn: () => parseResponse(adminApi.api.v1.admin.settings.$get()),
  });
}

export function useRegisters() {
  return useQuery({
    queryKey: ["admin", "registers"],
    queryFn: () => parseResponse(adminApi.api.v1.admin.registers.$get()),
  });
}

/** Every store, inactive ones included. */
export function useStores() {
  return useQuery({
    queryKey: ["admin", "stores"],
    queryFn: () => parseResponse(adminApi.api.v1.admin.stores.$get()),
  });
}

export const ERP_DELIVERIES_KEY = ["admin", "erp-deliveries"] as const;

/** Whether the business has the ERP, and how many sales need someone to look at them. */
export function useErpDeliverySummary(enabled = true) {
  return useQuery({
    queryKey: [...ERP_DELIVERIES_KEY, "summary"],
    queryFn: () => parseResponse(adminApi.api.v1.admin["erp-deliveries"].summary.$get()),
    enabled,
    refetchInterval: 60_000,
  });
}

export const HELD_SALES_KEY = ["admin", "held-sale-notes"] as const;

/** How many sales with a repeated number wait for a decision. */
export function useHeldSummary(enabled = true) {
  return useQuery({
    queryKey: [...HELD_SALES_KEY, "summary"],
    queryFn: () => parseResponse(adminApi.api.v1.admin["held-sale-notes"].summary.$get()),
    enabled,
    refetchInterval: 60_000,
  });
}

/** Filters of the cash movements list; `""` means "any". */
export interface CashMovementFilters {
  from: string;
  to: string;
  storeId: string;
  registerId: string;
  userId: string;
  direction: "" | CashMovementDirection;
  reason: "" | CashMovementReason;
  status: "" | CashMovementStatus;
  /** Only active loans with something still to pay back. */
  openLoans: boolean;
  page: number;
}

export const CASH_MOVEMENTS_KEY = ["admin", "cash-movements"] as const;
export const CASH_SUMMARY_KEY = ["admin", "cash-summary"] as const;

export function useCashMovements(filters: CashMovementFilters, enabled = true) {
  return useQuery({
    queryKey: [...CASH_MOVEMENTS_KEY, filters],
    queryFn: () =>
      parseResponse(
        adminApi.api.v1.admin["cash-movements"].$get({
          query: {
            page: String(filters.page),
            ...(filters.from ? { from: filters.from } : {}),
            ...(filters.to ? { to: filters.to } : {}),
            ...(filters.storeId ? { storeId: filters.storeId } : {}),
            ...(filters.registerId ? { registerId: filters.registerId } : {}),
            ...(filters.userId ? { userId: filters.userId } : {}),
            ...(filters.direction ? { direction: filters.direction } : {}),
            ...(filters.reason ? { reason: filters.reason } : {}),
            ...(filters.status ? { status: filters.status } : {}),
            ...(filters.openLoans ? { openLoans: "true" } : {}),
          },
        }),
      ),
    enabled,
    placeholderData: (previous) => previous,
  });
}

/** Expected cash per register and Lima day; both days are required by the API. */
export function useCashSummary(
  filters: { from: string; to: string; storeId: string; registerId: string },
  enabled = true,
) {
  return useQuery({
    queryKey: [...CASH_SUMMARY_KEY, filters],
    queryFn: () =>
      parseResponse(
        adminApi.api.v1.admin["cash-movements"].summary.$get({
          query: {
            from: filters.from,
            to: filters.to,
            ...(filters.storeId ? { storeId: filters.storeId } : {}),
            ...(filters.registerId ? { registerId: filters.registerId } : {}),
          },
        }),
      ),
    enabled,
    placeholderData: (previous) => previous,
  });
}
