import { schema } from "@ticketya/erp-db";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { app } from "../src/app";
import { parseRequest } from "../src/einvoicing/provider";
import { issueRequestSchema } from "../src/einvoicing/request";
import { sign } from "../src/einvoicing/sunat/sign";
import { buildDocument } from "../src/einvoicing/sunat/ubl";
import { sha256 } from "../src/lib/idempotency";
import { DEV_SESSION_HEADER } from "../src/lib/session";
import type { SaveSunatAccountRequest } from "../src/schemas/sunat-account";
import { getSunatAccount, openCertificate, openSunatAccount, saveSunatAccount } from "../src/services/sunat-account";
import { newPfx } from "./einvoicing/certificates";
import { factura, RUC } from "./einvoicing/samples";
import { hasValidSignature } from "./einvoicing/verify";
import { createTenant, env, useDb, writeAs } from "./helpers";

const db = useDb();
const certificate = { data: Buffer.from(newPfx("clave-pfx")).toString("base64"), password: "clave-pfx" };
const withoutRuc = { data: Buffer.from(newPfx("x", { unit: "SIN NUMERO" })).toString("base64"), password: "x" };
const sol = { user: "USUARIO1", password: "clave-sol" };
const guides = { clientId: "11111111-2222-3333-4444-555555555555", clientSecret: "clave-guias" };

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
      id: expect.any(String),
      login: { ruc: RUC, user: "USUARIO2", password: "otra" },
      certificate: first?.certificate,
      guides: null,
    });
    await save(tenantId, {
      certificate: { ...certificate, data: Buffer.from(newPfx("clave-pfx")).toString("base64") },
    });
    const third = await openSunatAccount(db, env, tenantId);
    expect(third?.login).toEqual(second?.login);
    expect(third?.certificate.privateKey).not.toEqual(second?.certificate.privateKey);
  });

  it("keeps the credentials of guides when the rest changes, but not for another RUC", async () => {
    const tenantId = await newTenant();
    await expect(save(tenantId, { guides })).rejects.toThrow("Registra tu certificado");
    expect(await save(tenantId, { certificate, sol })).toMatchObject({ guides: null });
    expect(await save(tenantId, { guides })).toMatchObject({ guides: { clientId: guides.clientId }, problem: null });
    await save(tenantId, { sol });
    await save(tenantId, { certificate, sol });
    const account = await openSunatAccount(db, env, tenantId);
    expect(account).toMatchObject({ guides, login: { user: "USUARIO1", password: "clave-sol" } });

    await setRuc(tenantId, "20999999991");
    await expect(save(tenantId, { guides })).rejects.toThrow("Cambiaste el RUC");
    expect(await save(tenantId, { certificate: withoutRuc, sol })).toMatchObject({ guides: null });
    expect((await openSunatAccount(db, env, tenantId))?.guides).toBeNull();
  });

  it("does not sign with the certificate of the previous RUC", async () => {
    const tenantId = await newTenant();
    await save(tenantId, { certificate, sol });
    await setRuc(tenantId, "20999999991");
    expect(await getSunatAccount(db, env, tenantId)).toMatchObject({ problem: "ruc_changed" });
    expect(await openSunatAccount(db, env, tenantId)).toBeNull();
    for (const half of [{ sol }, { certificate: withoutRuc }]) {
      await expect(save(tenantId, half)).rejects.toThrow("registra su certificado y su usuario SOL");
    }
    expect(await save(tenantId, { certificate: withoutRuc, sol })).toMatchObject({ problem: null });
  });

  it("does not sign with an expired one", async () => {
    const tenantId = await newTenant();
    await save(tenantId, { certificate, sol });
    await db
      .update(schema.sunatAccount)
      .set({ validTo: new Date("2026-02-01") })
      .where(eq(schema.sunatAccount.tenantId, tenantId));
    expect(await getSunatAccount(db, env, tenantId)).toMatchObject({ problem: "expired" });
    expect(await openSunatAccount(db, env, tenantId)).toBeNull();
  });

  it("asks for everything again when the key is not the one that encrypted it", async () => {
    const tenantId = await newTenant();
    await save(tenantId, { certificate, sol });
    const other = { ERP_SECRETS_KEY: Buffer.alloc(32, 7).toString("base64") };
    expect(await getSunatAccount(db, other, tenantId)).toMatchObject({ problem: "unreadable" });
    expect(await openSunatAccount(db, other, tenantId)).toBeNull();
    const saveWithOther = (request: SaveSunatAccountRequest) =>
      writeAs(db, tenantId, (w) => saveSunatAccount(w, other, request, openCertificate(request)));
    await expect(saveWithOther({ sol })).rejects.toThrow("registra otra vez");
    expect(await saveWithOther({ certificate, sol })).toMatchObject({ problem: null });
  });

  it("refuses a certificate that has not started or has expired", () => {
    const from = (years: [number, number]) => ({
      certificate: { data: Buffer.from(newPfx("x", { years })).toString("base64"), password: "x" },
    });
    expect(() => openCertificate(from([2090, 2095]))).toThrow("todavía no empieza");
    expect(() => openCertificate(from([2020, 2022]))).toThrow("ya venció");
  });

  it("leaves no secret in the database, not even in the audit log or the saved answers", async () => {
    const tenantId = await newTenant();
    await save(tenantId, { certificate, sol });
    await save(tenantId, { sol, guides });
    const accounts = await db.select().from(schema.sunatAccount).where(eq(schema.sunatAccount.tenantId, tenantId));
    const audit = await db.select().from(schema.auditLog).where(eq(schema.auditLog.tenantId, tenantId));
    expect(accounts).toHaveLength(2);
    const stored = accounts.map(({ secrets }) => secrets.toString("latin1")).join() + JSON.stringify(audit);
    for (const secret of ["clave-sol", "clave-pfx", "clave-guias", "privateKey", "secrets"])
      expect(stored).not.toContain(secret);
  });

  it("does not leave a hash that would let someone guess the SOL password", async () => {
    const tenantId = await newTenant();
    await save(tenantId, { certificate, sol });
    const session = { tenantId, user: { id: "u", name: "Rosa" }, roles: ["owner"], branches: "all" };
    const headers = {
      "Content-Type": "application/json",
      "Idempotency-Key": "clave-de-prueba",
      [DEV_SESSION_HEADER]: encodeURIComponent(JSON.stringify(session)),
    };
    const body = JSON.stringify({ sol });
    const path = "/api/v1/sunat-account";
    const context = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext;
    expect((await app.request(path, { method: "PUT", headers, body }, env, context)).status).toBe(200);
    const [saved] = await db.select().from(schema.idempotencyKey).where(eq(schema.idempotencyKey.tenantId, tenantId));
    expect(saved?.requestHash).toMatch(/^[0-9a-f]{64}$/);
    expect(saved?.requestHash).not.toBe(await sha256(JSON.stringify(["u", "PUT", path, body])));
  });
});
