import { randomUUID } from "node:crypto";
import { type Database, schema } from "@ticketya/erp-db";
import { afterAll, inject } from "vitest";
import { type AuditEntry, recordAudit } from "../src/lib/audit";
import { systemBranches } from "../src/lib/branch-access";
import { openDb } from "../src/lib/db";
import { inTransaction } from "../src/lib/transaction";
import type { Write } from "../src/lib/write";
import type { Bindings } from "../src/types";

export const env: Bindings = {
  ERP_DB: { connectionString: inject("databaseUrl") },
  ERP_ENV: "development",
  ERP_DEV_SESSIONS: "on",
  ERP_APP_URL: "http://localhost:3001",
  TICKETYA_APP_URL: "http://localhost:3000",
  ERP_SERVICE_SECRET: "secret",
  ERP_SECRETS_KEY: "bG9jYWwta2V5LW9ubHktZm9yLWRldmVsb3BtZW50LTE=",
  ERP_PUBLIC_LIMIT: { limit: async () => ({ success: true }) },
  ERP_SENDS: { sendBatch: async () => {} },
  // The e2e specs use the real one; tests that need an answer replace a method.
  TICKETYA: {
    redeemCode: async () => null,
    getIdentity: async () => null,
    signOut: async () => {},
    listMembers: async () => [],
    catalogChanged: async () => {},
    listStores: async () => [],
    confirmMessages: async () => {},
    readMessage: async () => null,
    listSales: async () => ({ sales: [], next: null }),
    saveDocumentStatuses: async () => [],
  },
};

/** Database of the test file, closed when it ends. */
export function useDb(): Database {
  const { db, close } = openDb(env);
  afterAll(close);
  return db;
}

/** A new tenant with its company. */
export async function createTenant(db: Database) {
  const tenantId = `t-${randomUUID()}`;
  const [company] = await db
    .insert(schema.company)
    .values({ tenantId, ruc: "20999999991", legalName: "Empresa de prueba" })
    .returning();
  if (!company) throw new Error("no company");
  return { tenantId, company };
}

/** Calls a service like `write` does, without a request. */
export function writeAs<T>(db: Database, tenantId: string, run: (w: Write) => Promise<T>) {
  return inTransaction(db, (tx) => {
    const audit = (...entries: AuditEntry[]) => recordAudit(tx, { tenantId, userId: "u" }, ...entries);
    return run({ tx, tenantId, userId: "u", branches: systemBranches(), audit });
  });
}
