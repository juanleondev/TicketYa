import { WorkerEntrypoint } from "cloudflare:workers";
import {
  type CatalogChangesRequest,
  catalogChangesRequestSchema,
  createMessage,
  type ErpCatalog as ErpCatalogContract,
} from "@ticketya/contracts";
import { openDb } from "../lib/db";
import { checkServiceSecret } from "../lib/service-secret";
import { listCatalogChanges } from "../services/catalog-feed";
import type { Bindings } from "../types";

/**
 * What the TicketYa API may ask, through its service binding only: none of this is a route, so it
 * cannot be reached from the Internet.
 */
export class ErpCatalog extends WorkerEntrypoint<Bindings> implements ErpCatalogContract {
  async changes(secret: string, input: CatalogChangesRequest) {
    await checkServiceSecret(this.env.ERP_SERVICE_SECRET, secret);
    const request = catalogChangesRequestSchema.parse(input);
    const { db, close } = openDb(this.env);
    try {
      return createMessage({
        id: crypto.randomUUID(),
        type: "catalog.changes",
        version: 1,
        tenantId: request.tenantId,
        occurredAt: new Date().toISOString(),
        data: await listCatalogChanges(db, request),
      });
    } finally {
      this.ctx.waitUntil(close());
    }
  }
}
