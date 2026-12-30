import { type ErpService, erpIdentitySchema, erpMemberSchema, erpStoreSchema, type Message } from "@ticketya/contracts";
import { z } from "zod";
import type { Bindings } from "../types";
import { fail } from "./errors";

const NO_ACCESS_CHECK = "No pudimos comprobar tu acceso con TicketYa. Inténtalo de nuevo en unos minutos.";

/**
 * TicketYa, through the service binding. When it cannot answer, users see 503 and not 401: their
 * session may be fine, and sending them to sign in again would not help.
 */
export function ticketya(env: Bindings) {
  const call = async <T>(
    run: (service: ErpService, secret: string) => Promise<T>,
    message = NO_ACCESS_CHECK,
  ): Promise<T> => {
    try {
      return await run(env.TICKETYA, env.ERP_SERVICE_SECRET ?? "");
    } catch (error) {
      console.error("TicketYa did not answer", error);
      fail(503, message);
    }
  };
  return {
    redeemCode: (code: string) =>
      call(async (service, secret) =>
        z
          .string()
          .min(1)
          .nullable()
          .parse(await service.redeemCode(secret, code)),
      ),
    getIdentity: (token: string) =>
      call(async (service, secret) => erpIdentitySchema.nullable().parse(await service.getIdentity(secret, token))),
    signOut: (token: string) => call((service, secret) => service.signOut(secret, token)),
    catalogChanged: (tenantId: string) => call((service, secret) => service.catalogChanged(secret, tenantId)),
    saveDocumentStatuses: (tenantId: string, messages: Message<"document.status">[]) =>
      call(async (service, secret) =>
        z.array(z.string()).parse(await service.saveDocumentStatuses(secret, tenantId, messages)),
      ),
    listMembers: (tenantId: string) =>
      call(async (service, secret) => z.array(erpMemberSchema).parse(await service.listMembers(secret, tenantId))),
    listStores: (tenantId: string) =>
      call(
        async (service, secret) => z.array(erpStoreSchema).parse(await service.listStores(secret, tenantId)),
        "No pudimos leer tus tiendas de TicketYa. Inténtalo de nuevo en unos minutos.",
      ),
  };
}
