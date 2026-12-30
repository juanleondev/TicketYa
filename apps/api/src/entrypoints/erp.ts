import { WorkerEntrypoint } from "cloudflare:workers";
import type { ErpService as ErpServiceContract } from "@ticketya/contracts";
import { createDb } from "@ticketya/db";
import { sha256Hex, timingSafeEqualHex } from "../lib/hash";
import { noteErpChange } from "../services/erp-catalog";
import { confirmDelivery, readDelivery } from "../services/erp-delivery";
import { listErpSales } from "../services/erp-sales";
import { endErpSession, findErpIdentity, listErpMembers, redeemErpCode } from "../services/erp-sessions";
import { saveDocumentStatuses } from "../services/sale-documents";
import { listStores } from "../services/stores";
import type { Bindings } from "../types";

/**
 * What the ERP API may ask, through its service binding only: none of this is a route, so it
 * cannot be reached from the Internet.
 */
export class ErpService extends WorkerEntrypoint<Bindings> implements ErpServiceContract {
  async redeemCode(secret: string, code: string) {
    return redeemErpCode(await this.#db(secret), code);
  }

  async getIdentity(secret: string, token: string) {
    return findErpIdentity(await this.#db(secret), token);
  }

  async signOut(secret: string, token: string) {
    await endErpSession(await this.#db(secret), token);
  }

  async listMembers(secret: string, tenantId: string) {
    return listErpMembers(await this.#db(secret), tenantId);
  }

  async catalogChanged(secret: string, tenantId: string) {
    await noteErpChange(await this.#db(secret), tenantId);
  }

  async listStores(secret: string, tenantId: string) {
    const stores = await listStores(await this.#db(secret), tenantId);
    return stores.map(({ id, name, active }) => ({ id, name, active }));
  }

  async confirmMessages(secret: string, tenantId: string, messageIds: string[]) {
    await confirmDelivery(await this.#db(secret), tenantId, messageIds);
  }

  async readMessage(secret: string, tenantId: string, messageId: string) {
    return readDelivery(await this.#db(secret), tenantId, messageId);
  }

  async listSales(secret: string, tenantId: string, range: { from: string; to: string; after?: string }) {
    return listErpSales(await this.#db(secret), tenantId, range);
  }

  async saveDocumentStatuses(secret: string, tenantId: string, messages: unknown[]) {
    return saveDocumentStatuses(await this.#db(secret), tenantId, messages);
  }

  /** The database, only for a caller with the shared secret. */
  async #db(secret: string) {
    const expected = this.env.ERP_SERVICE_SECRET;
    if (!expected) throw new Error("ERP_SERVICE_SECRET is not set");
    if (!timingSafeEqualHex(await sha256Hex(String(secret)), await sha256Hex(expected))) {
      throw new Error("Wrong ERP_SERVICE_SECRET");
    }
    return createDb(this.env.DB);
  }
}
