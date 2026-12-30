import { schema } from "@ticketya/erp-db";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { parseRequest } from "../src/einvoicing/provider";
import { issueRequestSchema } from "../src/einvoicing/request";
import { sign } from "../src/einvoicing/sunat/sign";
import { buildDocument } from "../src/einvoicing/sunat/ubl";
import type { SaveSunatAccountRequest } from "../src/schemas/sunat-account";
import { getSunatAccount, openCertificate, openSunatAccount, saveSunatAccount } from "../src/services/sunat-account";
import { newPfx } from "./einvoicing/certificates";
import { factura, RUC } from "./einvoicing/samples";
import { hasValidSignature } from "./einvoicing/verify";
import { createTenant, env, useDb, writeAs } from "./helpers";

const db = useDb();
const certificate = { data: Buffer.from(newPfx("clave-pfx")).toString("base64"), password: "clave-pfx" };
const sol = { user: "USUARIO1", password: "clave-sol" };

async function newTenant() {
  const { tenantId } = await createTenant(db);
  await setRuc(tenantId, RUC);
  return tenantId;
}
const setRuc = (tenantId: string, ruc: string) =>
  db.update(schema.company).set({ ruc }).where(eq(schema.company.tenantId, tenantId));
const save = (tenantId: string, request: SaveSunatAccountRequest) =>
  writeAs(db, tenantId, (w) => saveSunatAccount(w, env, request, openCertificate(request)));

describe("SUNAT account", () => {
  it("gives the queue what it needs to sign", async () => {
    const tenantId = await newTenant();
    expect(await openSunatAccount(db, env, tenantId)).toBeNull();
    await save(tenantId, { certificate, sol });
    const account = await openSunatAccount(db, env, tenantId);
    if (!account) throw new Error("no account");
    expect(account.login).toEqual({ ruc: RUC, user: "USUARIO1", password: "clave-sol" });
    const unsigned = buildDocument(parseRequest(issueRequestSchema, factura()));
    expect(hasValidSignature((await sign(unsigned, account.certificate)).xml)).toBe(true);
  });

  it("changes one part and keeps the other", async () => {
    const tenantId = await newTenant();
    await save(tenantId, { certificate, sol });
    const first = await openSunatAccount(db, env, tenantId);
    await save(tenantId, { sol: { user: "USUARIO2", password: "otra" } });
    const second = await openSunatAccount(db, env, tenantId);
    expect(second).toEqual({
      login: { ruc: RUC, user: "USUARIO2", password: "otra" },
      certificate: first?.certificate,
    });
    await save(tenantId, {
      certificate: { ...certificate, data: Buffer.from(newPfx("clave-pfx")).toString("base64") },
    });
    const third = await openSunatAccount(db, env, tenantId);
    expect(third?.login).toEqual(second?.login);
    expect(third?.certificate.privateKey).not.toEqual(second?.certificate.privateKey);
  });

  it("does not sign with the certificate of the previous RUC", async () => {
    const tenantId = await newTenant();
    await save(tenantId, { certificate, sol });
    await setRuc(tenantId, "20999999991");
    expect(await getSunatAccount(db, tenantId)).toMatchObject({ problem: "ruc_changed" });
    expect(await openSunatAccount(db, env, tenantId)).toBeNull();
    await expect(save(tenantId, { sol })).rejects.toThrow("sube su certificado");
  });

  it("does not sign with an expired one", async () => {
    const tenantId = await newTenant();
    await save(tenantId, { certificate, sol });
    await db
      .update(schema.sunatAccount)
      .set({ validTo: new Date("2026-02-01") })
      .where(eq(schema.sunatAccount.tenantId, tenantId));
    expect(await getSunatAccount(db, tenantId)).toMatchObject({ problem: "expired" });
    expect(await openSunatAccount(db, env, tenantId)).toBeNull();
  });

  it("leaves no secret in the database, not even in the audit log or the saved answers", async () => {
    const tenantId = await newTenant();
    await save(tenantId, { certificate, sol });
    await save(tenantId, { sol });
    const accounts = await db.select().from(schema.sunatAccount).where(eq(schema.sunatAccount.tenantId, tenantId));
    const audit = await db.select().from(schema.auditLog).where(eq(schema.auditLog.tenantId, tenantId));
    expect(accounts).toHaveLength(2);
    const stored = accounts.map(({ secrets }) => secrets.toString("latin1")).join() + JSON.stringify(audit);
    for (const secret of ["clave-sol", "clave-pfx", "privateKey", "secrets"]) expect(stored).not.toContain(secret);
  });
});
