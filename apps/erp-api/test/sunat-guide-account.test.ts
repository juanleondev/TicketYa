import { schema } from "@ticketya/erp-db";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  deleteSunatGuideAccount,
  getSunatGuideAccount,
  openGuideCredentials,
  saveSunatGuideAccount,
} from "../src/services/sunat-guide-account";
import { RUC } from "./einvoicing/samples";
import { createTenant, env, useDb, writeAs } from "./helpers";

const db = useDb();
const first = { clientId: "11111111-2222-3333-4444-555555555555", clientSecret: "secreto-uno" };
const second = { clientId: "66666666-2222-3333-4444-555555555555", clientSecret: "secreto-dos" };

async function newTenant() {
  const { tenantId } = await createTenant(db);
  await setRuc(tenantId, RUC);
  return tenantId;
}
const setRuc = (tenantId: string, ruc: string) =>
  db.update(schema.company).set({ ruc }).where(eq(schema.company.tenantId, tenantId));
const save = (tenantId: string, request: typeof first) =>
  writeAs(db, tenantId, (w) => saveSunatGuideAccount(w, env, request));

describe("credentials of guides", () => {
  it("are replaced, and the ones before stay", async () => {
    const tenantId = await newTenant();
    expect(await openGuideCredentials(db, env, tenantId)).toBeNull();
    await save(tenantId, first);
    expect(await openGuideCredentials(db, env, tenantId)).toEqual({ id: expect.any(String), ...first });
    await save(tenantId, second);
    expect(await openGuideCredentials(db, env, tenantId)).toMatchObject(second);
    await writeAs(db, tenantId, deleteSunatGuideAccount);
    expect(await openGuideCredentials(db, env, tenantId)).toBeNull();
    const { sunatGuideAccount } = schema;
    const rows = await db.select().from(sunatGuideAccount).where(eq(sunatGuideAccount.tenantId, tenantId));
    expect(rows.map(({ clientId, deletedAt }) => [clientId, deletedAt !== null]).sort()).toEqual([
      [first.clientId, true],
      [second.clientId, true],
    ]);
  });

  it("are not used for another RUC, nor with another key", async () => {
    const tenantId = await newTenant();
    await save(tenantId, first);
    const other = { ERP_SECRETS_KEY: Buffer.alloc(32, 7).toString("base64") };
    expect(await openGuideCredentials(db, other, tenantId)).toBeNull();
    expect(await getSunatGuideAccount(db, other, tenantId)).toEqual({
      clientId: first.clientId,
      problem: "unreadable",
    });
    await setRuc(tenantId, "20999999991");
    expect(await openGuideCredentials(db, env, tenantId)).toBeNull();
    expect(await getSunatGuideAccount(db, env, tenantId)).toMatchObject({ problem: "ruc_changed" });
    expect(await save(tenantId, second)).toEqual({ clientId: second.clientId, problem: null });
  });

  it("leave no secret in the database, not even in the audit log", async () => {
    const tenantId = await newTenant();
    await save(tenantId, first);
    await save(tenantId, second);
    const { sunatGuideAccount, auditLog } = schema;
    const rows = await db.select().from(sunatGuideAccount).where(eq(sunatGuideAccount.tenantId, tenantId));
    const audit = await db.select().from(auditLog).where(eq(auditLog.tenantId, tenantId));
    const stored = rows.map(({ secrets }) => secrets.toString("latin1")).join() + JSON.stringify(audit);
    expect(stored).toContain(first.clientId);
    for (const secret of ["secreto-", "clientSecret", "secrets"]) expect(stored).not.toContain(secret);
  });
});
