import type { Transaction } from "@ticketya/erp-db";
import type { Context } from "hono";
import { reportSales } from "../services/register-sale-reports";
import type { AppEnv } from "../types";
import { type AuditEntry, recordAudit } from "./audit";
import type { BranchAccess } from "./branch-access";
import { openDb } from "./db";
import { fail } from "./errors";
import { hmacSha256, runOnce, sha256 } from "./idempotency";
import { NOT_SAVED_HEADER } from "./session";
import { ticketya } from "./ticketya";
import { inTransaction } from "./transaction";

export interface Write {
  tx: Transaction;
  tenantId: string;
  userId: string;
  /** Where the user may write. */
  branches: BranchAccess;
  /** Several at once when a request changes many rows: each query is a trip to the database. */
  audit: (...entries: AuditEntry[]) => Promise<void>;
}

/** Also without a user: the sending to SUNAT works on its own. */
export type SystemWrite = Omit<Write, "userId"> & { userId: string | null };

export interface WriteOptions {
  /** Answer 400 without an `Idempotency-Key`: for writes that a retry would duplicate. */
  requireKey?: boolean;
  /** For requests that carry a password: a Worker secret, so that what is saved of the request cannot be used to guess it. */
  hashKey?: string | undefined;
}

/** Tables whose rows the registers have a copy of, see `services/catalog-feed.ts`. */
const CATALOG_ENTITIES = new Set(["product", "product_family", "brand", "unit"]);

/** Tells TicketYa after the answer: the registers may wait, whoever is saving may not. */
function announceCatalog(c: Context<AppEnv>, tenantId: string): void {
  const told = ticketya(c.env)
    .catalogChanged(tenantId)
    // Already logged. The nightly copy brings the change.
    .catch(() => {});
  c.executionCtx.waitUntil(told);
}

/** What a register sale can change with, see `services/register-sale-reports.ts`. */
const REPORTED_ENTITIES = new Set(["register_sale", "sales_document", "sales_void"]);

/**
 * Tells TicketYa the number or the state of a document, after the answer. If it fails, the next change or the scheduled
 * run does it. `write` calls it: only what changes a sale outside of it, or after it, has to.
 */
export function announceSales(c: Context<AppEnv>): void {
  const run = async () => {
    // The database of the request closes with it.
    const { db, close } = openDb(c.env);
    try {
      await reportSales(db, c.env, c.get("tenantId"));
    } finally {
      await close();
    }
  };
  c.executionCtx.waitUntil(run());
}

/**
 * How every route writes: one transaction, at least one audit row, and the saved answer when the
 * request repeats an `Idempotency-Key`. Returns the response body, which must be plain JSON.
 */
export async function write<T>(
  c: Context<AppEnv>,
  run: (write: Write) => Promise<T>,
  options: WriteOptions = {},
): Promise<T> {
  const tenantId = c.get("tenantId");
  const userId = c.get("session").user.id;
  const branches = c.get("branches");
  const key = c.req.header("Idempotency-Key");
  if (key === undefined && options.requireKey) fail(400, "Falta la clave de operación (Idempotency-Key).");
  if (key !== undefined && !/^[\w-]{8,100}$/.test(key))
    fail(400, "La clave de operación (Idempotency-Key) no es válida.");

  let catalogChanged = false;
  let salesChanged = false;
  const audited = async (tx: Transaction) => {
    let entries = 0;
    const result = await run({
      tx,
      tenantId,
      userId,
      branches,
      audit: async (...added) => {
        await recordAudit(tx, { tenantId, userId }, ...added);
        entries += added.length;
        if (added.some(({ entity }) => CATALOG_ENTITIES.has(entity))) catalogChanged = true;
        if (added.some(({ entity }) => REPORTED_ENTITIES.has(entity))) salesChanged = true;
      },
    });
    if (entries === 0) throw new Error(`${c.req.method} ${c.req.path} wrote without an audit row`);
    branches.assertChecked();
    return result;
  };

  if (key === undefined) {
    const result = await inTransaction(c.get("db"), audited);
    if (catalogChanged) announceCatalog(c, tenantId);
    if (salesChanged) announceSales(c);
    return result;
  }
  const { pathname, search } = new URL(c.req.url);
  const request = JSON.stringify([userId, c.req.method, pathname + search, await c.req.text()]);
  const requestHash = await (options.hashKey ? hmacSha256(options.hashKey, request) : sha256(request));
  let notSaved = false;
  const { result, replayed } = await inTransaction(c.get("db"), (tx) => {
    // It may start again after a deadlock.
    notSaved = false;
    return runOnce(tx, { tenantId, key, requestHash }, async () => {
      try {
        return await audited(tx);
      } catch (error) {
        notSaved = true;
        throw error;
      }
    });
  }).catch((error) => {
    if (notSaved) c.header(NOT_SAVED_HEADER, "true");
    throw error;
  });
  if (replayed) {
    branches.markChecked();
    c.header("Idempotency-Replayed", "true");
  }
  if (catalogChanged) announceCatalog(c, tenantId);
  if (salesChanged) announceSales(c);
  return result;
}
