import type { AppType } from "@ticketya/api";
import { DetailedError, hc, parseResponse } from "hono/client";
import { getDeviceRegistration } from "./device";

/**
 * Typed clients for the Hono API (Hono RPC). Same origin: `/api/*` is proxied
 * to the API Worker. Use `parseResponse(client.x.$get())` to get the typed
 * body or a thrown `DetailedError`, and `apiErrorMessage` to show it.
 */

/** Admin panel: authenticated by the Better Auth session cookie. */
export const adminApi = hc<AppType>("/", { init: { credentials: "include" } });

/** @deprecated Session-based client of the old `/v1/sync` routes; use `adminApi` or `posApi`. */
export const api = adminApi;

/** POS client authenticated with an explicit device token. */
export function createPosApi(token: string) {
  return hc<AppType>("/", { headers: { Authorization: `Bearer ${token}` } });
}

/** Linked phone client (`/api/v1/companion/*`), authenticated with the phone token. */
export function createCompanionApi(token: string) {
  return hc<AppType>("/", { headers: { Authorization: `Bearer ${token}` } });
}

/** Authorization header for the activated device, or none when not activated. */
export async function deviceAuthHeaders(): Promise<Record<string, string>> {
  const device = await getDeviceRegistration();
  return device ? { Authorization: `Bearer ${device.token}` } : {};
}

const posClient = hc<AppType>("/", { headers: deviceAuthHeaders });

/** POS client that reads the device token from Dexie on every request. */
export function posApi() {
  return posClient;
}

export { DetailedError, parseResponse };

/** HTTP status of a failed `parseResponse`, or undefined for network errors. */
export function apiErrorStatus(error: unknown): number | undefined {
  return error instanceof DetailedError && typeof error.statusCode === "number" ? error.statusCode : undefined;
}

/** What the server answered in `error`, as it is. */
export function apiErrorText(error: unknown): string | undefined {
  if (!(error instanceof DetailedError)) return undefined;
  const data = (error.detail as { data?: unknown } | undefined)?.data;
  return data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : undefined;
}

/** User-facing (Spanish) message for an API or network error. */
export function apiErrorMessage(error: unknown, fallback = "Ocurrió un error inesperado. Inténtalo de nuevo."): string {
  if (error instanceof DetailedError) {
    const status = apiErrorStatus(error);
    if (status === 401) return "Tu sesión expiró o el dispositivo no está autorizado.";
    if (status === 403) return "No tienes permisos para realizar esta acción.";
    return apiErrorText(error) ?? fallback;
  }
  // fetch rejects with a TypeError when the network is down.
  if (error instanceof TypeError) return "No hay conexión con el servidor.";
  return fallback;
}
