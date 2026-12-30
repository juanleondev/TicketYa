import { WorkerEntrypoint } from "cloudflare:workers";
import {
  type CatalogChangesRequest,
  type CatalogLookupRequest,
  type CustomerNameAnswer,
  type CustomerNameRequest,
  catalogChangesRequestSchema,
  catalogLookupRequestSchema,
  createMessage,
  customerNameRequestSchema,
  type ErpCatalog as ErpCatalogContract,
  type PrintDocumentAnswer,
  type PrintDocumentRequest,
  printDocumentRequestSchema,
  type ShareDocumentAnswer,
} from "@ticketya/contracts";
import type { Database } from "@ticketya/erp-db";
import { openDb } from "../lib/db";
import { createDocumentLookup } from "../lib/document-lookup";
import { describeError } from "../lib/errors";
import { checkServiceSecret } from "../lib/service-secret";
import { listCatalogChanges, lookupCatalog } from "../services/catalog-feed";
import { findCustomerName } from "../services/parties";
import { printRegisterDocument, shareRegisterDocument } from "../services/register-sale-print";
import type { Bindings } from "../types";

/**
 * What the TicketYa API may ask, through its service binding only: none of this is a route, so it
 * cannot be reached from the Internet.
 */
export class ErpCatalog extends WorkerEntrypoint<Bindings> implements ErpCatalogContract {
  async changes(secret: string, input: CatalogChangesRequest) {
    await checkServiceSecret(this.env.ERP_SERVICE_SECRET, secret);
    const request = catalogChangesRequestSchema.parse(input);
    const data = await this.#open((db) => listCatalogChanges(db, request));
    return createMessage({ ...envelope(request), type: "catalog.changes", version: 1, data });
  }

  async lookup(secret: string, input: CatalogLookupRequest) {
    await checkServiceSecret(this.env.ERP_SERVICE_SECRET, secret);
    const request = catalogLookupRequestSchema.parse(input);
    const data = await this.#open((db) => lookupCatalog(db, request));
    return createMessage({ ...envelope(request), type: "catalog.lookup", version: 1, data });
  }

  async printDocument(secret: string, input: PrintDocumentRequest): Promise<PrintDocumentAnswer> {
    await checkServiceSecret(this.env.ERP_SERVICE_SECRET, secret);
    const request = printDocumentRequestSchema.parse(input);
    return this.#open((db) => printRegisterDocument(db, request));
  }

  async previewDocument(secret: string, input: PrintDocumentRequest): Promise<PrintDocumentAnswer> {
    await checkServiceSecret(this.env.ERP_SERVICE_SECRET, secret);
    const request = printDocumentRequestSchema.parse(input);
    return this.#open((db) => printRegisterDocument(db, request, { preview: true }));
  }

  async shareDocument(secret: string, input: PrintDocumentRequest): Promise<ShareDocumentAnswer> {
    await checkServiceSecret(this.env.ERP_SERVICE_SECRET, secret);
    const request = printDocumentRequestSchema.parse(input);
    return this.#open((db) => shareRegisterDocument(db, this.env, request));
  }

  async customerName(secret: string, input: CustomerNameRequest): Promise<CustomerNameAnswer> {
    await checkServiceSecret(this.env.ERP_SERVICE_SECRET, secret);
    const request = customerNameRequestSchema.parse(input);
    try {
      return await this.#open((db) => findCustomerName(db, request, createDocumentLookup(this.env)));
    } catch (error) {
      // Not the error itself: a failed query carries the number.
      console.error(`Customer name failed: ${describeError(error)}`);
      return { status: "unavailable" };
    }
  }

  async #open<T>(run: (db: Database) => Promise<T>): Promise<T> {
    const { db, close } = openDb(this.env);
    try {
      return await run(db);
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
