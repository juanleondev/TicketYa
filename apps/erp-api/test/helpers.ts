import { randomUUID } from "node:crypto";
import { type Database, schema } from "@ticketya/erp-db";
import { afterAll, inject } from "vitest";
import { openDb } from "../src/lib/db";
import type { Bindings } from "../src/types";

export const env: Bindings = {
  ERP_DB: { connectionString: inject("databaseUrl") },
  ERP_ENV: "development",
  ERP_DEV_SESSIONS: "on",
  ERP_APP_URL: "http://localhost:3001",
  TICKETYA_APP_URL: "http://localhost:3000",
  ERP_SERVICE_SECRET: "secret",
  // The e2e specs use the real one; tests that need an answer replace a method.
  TICKETYA: {
    redeemCode: async () => null,
    getIdentity: async () => null,
    signOut: async () => {},
    listMembers: async () => [],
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
