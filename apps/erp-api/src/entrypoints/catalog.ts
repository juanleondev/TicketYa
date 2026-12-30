import { WorkerEntrypoint } from "cloudflare:workers";
import {
  type CatalogChangesRequest,
  type CatalogLookupRequest,
  catalogChangesRequestSchema,
  catalogLookupRequestSchema,
  createMessage,
  type ErpCatalog as ErpCatalogContract,
} from "@ticketya/contracts";
import type { Database } from "@ticketya/erp-db";
import { openDb } from "../lib/db";
import { checkServiceSecret } from "../lib/service-secret";
import { listCatalogChanges, lookupCatalog } from "../services/catalog-feed";
import type { Bindings } from "../types";

/**
 * What the TicketYa API may ask, through its service binding only: none of this is a route, so it
 * cannot be reached from the Internet.
 */
export class ErpCatalog extends WorkerEntrypoint<Bindings> implements ErpCatalogContract {
  async changes(secret: string, input: CatalogChangesRequest) {
    await checkServiceSecret(this.env.ERP_SERVICE_SECRET, secret);
    const request = catalogChangesRequestSchema.parse(input);
    const data = await this.#read((db) => listCatalogChanges(db, request));
    return createMessage({ ...envelope(request), type: "catalog.changes", version: 1, data });
  }

  async lookup(secret: string, input: CatalogLookupRequest) {
    await checkServiceSecret(this.env.ERP_SERVICE_SECRET, secret);
    const request = catalogLookupRequestSchema.parse(input);
    const data = await this.#read((db) => lookupCatalog(db, request));
    return createMessage({ ...envelope(request), type: "catalog.lookup", version: 1, data });
  }

  async #read<T>(read: (db: Database) => Promise<T>): Promise<T> {
    const { db, close } = openDb(this.env);
    try {
      return await read(db);
    } finally {
      this.ctx.waitUntil(close());
    }
  }
}

const envelope = ({ tenantId }: { tenantId: string }) => ({
  id: crypto.randomUUID(),
  tenantId,
  occurredAt: new Date().toISOString(),
});
