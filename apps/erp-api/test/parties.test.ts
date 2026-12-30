import { randomUUID } from "node:crypto";
import { schema } from "@ticketya/erp-db";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { ErpCatalog } from "../src/entrypoints/catalog";
import { createDocumentLookup, decolectaLookup } from "../src/lib/document-lookup";
import { DEV_SESSION_HEADER } from "../src/lib/session";
import { inTransaction, lockRow } from "../src/lib/transaction";
import { createTenant, env, useDb } from "./helpers";

const { party } = schema;
const db = useDb();
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

function send(tenantId: string, method: string, path: string, body?: object, bindings = env) {
  const session = { tenantId, user: { id: "u1", name: "Ana" }, roles: ["owner"] };
  const headers = { [DEV_SESSION_HEADER]: JSON.stringify(session), "Content-Type": "application/json" };
  return app.request(`/api/v1/parties${path}`, { method, headers, body: JSON.stringify(body) }, bindings, ctx);
}

async function createCustomer(tenantId: string) {
  const [row] = await db
    .insert(party)
    .values({
      tenantId,
      docType: "dni",
      docNumber: "12345678",
      name: "P",
      isCustomer: true,
      isSupplier: false,
      searchText: "p",
    })
    .returning();
  if (!row) throw new Error("no party");
  return row;
}

describe("a customer with documents", () => {
  // Any table with a foreign key counts; the real ones come with later tasks.
  beforeAll(async () => {
    await db.execute(sql`create table "test Document" (tenant_id text not null, "party Id" uuid, deleted_at timestamptz,
      foreign key (tenant_id, "party Id") references party (tenant_id, id) on delete restrict)`);
  });
  const addDocument = (tenantId: string, id: string, deletedAt: Date | null = null) =>
    sql`insert into "test Document" values (${tenantId}, ${id}, ${deletedAt?.toISOString() ?? null})`;

  it("cannot be deleted or change its document, even if the documents were deleted", async () => {
    const { tenantId } = await createTenant(db);
    const { id } = await createCustomer(tenantId);
    await db.execute(addDocument(tenantId, id, new Date()));
    const deleted = await send(tenantId, "DELETE", `/${id}`);
    expect(deleted.status).toBe(409);
    expect(await deleted.json()).toEqual({ error: "No puedes eliminarlo porque ya tiene operaciones registradas." });
    const document = { docType: "dni", docNumber: "87654321" };
    expect((await send(tenantId, "PATCH", `/${id}`, { document })).status).toBe(409);
    expect((await send(tenantId, "PATCH", `/${id}`, { name: "Otro" })).status).toBe(200);
    const [after] = await db.select().from(party).where(eq(party.id, id));
    expect(after).toMatchObject({ deletedAt: null, docNumber: "12345678", name: "Otro" });
  });

  it("is protected from a document being issued at the same time", async () => {
    const { tenantId } = await createTenant(db);
    const { id } = await createCustomer(tenantId);
    let deleting: Promise<Response> | undefined;
    await inTransaction(db, async (tx) => {
      await lockRow(tx, party, tenantId, id);
      await tx.execute(addDocument(tenantId, id));
      deleting = Promise.resolve(send(tenantId, "DELETE", `/${id}`));
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect((await deleting)?.status).toBe(409);
  });

  it("can be deleted when only others have documents", async () => {
    const { tenantId } = await createTenant(db);
    const other = await createTenant(db);
    const { id } = await createCustomer(tenantId);
    await db.execute(addDocument(other.tenantId, (await createCustomer(other.tenantId)).id));
    expect((await send(tenantId, "DELETE", `/${id}`)).status).toBe(200);
  });
});

describe("Decolecta", () => {
  const answer = (status: number, body: unknown) => vi.fn(async () => Response.json(body, { status }));
  const RUC = { docType: "ruc", docNumber: "20999999019" } as const;
  const DNI = { docType: "dni", docNumber: "12345678" } as const;

  it("reads a company", async () => {
    const send = answer(200, {
      razon_social: "EMPRESA S.A.C.",
      estado: "ACTIVO",
      condicion: "HABIDO",
      direccion: "AV. EJEMPLO 123",
      ubigeo: "150131",
      distrito: "SAN ISIDRO",
      provincia: "LIMA",
      departamento: "LIMA",
    });
    expect(await decolectaLookup("secret", send)(RUC)).toEqual({
      name: "EMPRESA S.A.C.",
      address: "AV. EJEMPLO 123, SAN ISIDRO - LIMA - LIMA",
      ubigeo: "150131",
      taxStatus: "ACTIVO",
      taxCondition: "HABIDO",
      taxCheckedAt: expect.any(String),
    });
    expect(send).toHaveBeenCalledWith(
      "https://api.decolecta.com/v1/sunat/ruc?numero=20999999019",
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer secret" }) }),
    );
  });

  it("reads a person, and a RUC without address", async () => {
    expect(await decolectaLookup("t", answer(200, { full_name: "PÉREZ ANA" }))(DNI)).toMatchObject({
      name: "PÉREZ ANA",
    });
    const person = { razon_social: "PÉREZ ANA", estado: "ACTIVO", direccion: "-", ubigeo: "-", distrito: "-" };
    expect(await decolectaLookup("t", answer(200, person))(RUC)).toMatchObject({ address: null, ubigeo: null });
  });

  it("tells a number that does not exist from a failure", async () => {
    expect(await decolectaLookup("t", answer(422, { message: "ruc no valido" }))(RUC)).toBeNull();
    for (const status of [400, 401, 429, 500]) {
      await expect(decolectaLookup("t", answer(status, {}))(RUC)).rejects.toThrow(`status ${status}`);
    }
    await expect(decolectaLookup("t", answer(200, {}))(RUC)).rejects.toThrow();
  });

  it("is used only with a token, and the fake only in development", () => {
    expect(createDocumentLookup({ ...env, ERP_ENV: "production" })).toBeNull();
    expect(createDocumentLookup({ ...env, ERP_ENV: "staging" })).toBeNull();
    expect(createDocumentLookup(env)).not.toBeNull();
  });

  it("without it, the user types the data", async () => {
    const { tenantId } = await createTenant(db);
    // Development sessions with a service that refuses the token.
    vi.stubGlobal("fetch", answer(401, {}));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await send(tenantId, "POST", "/lookup", DNI, { ...env, ERP_LOOKUP_TOKEN: "t" });
      expect(await response.json()).toEqual({ status: "unavailable" });
      expect(log.mock.calls).toEqual([["Document lookup failed: status 401"]]);
    } finally {
      vi.unstubAllGlobals();
      log.mockRestore();
    }
  });
});

it("personal data does not reach the logs", async () => {
  const { tenantId } = await createTenant(db);
  const lines: unknown[] = [];
  const spies = (["log", "error"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation((...args) => void lines.push(...args)),
  );
  const name = `Secreto ${randomUUID()}`;
  const data = { docType: "dni", docNumber: "44556677", name, isCustomer: true };
  await send(tenantId, "POST", "", data);
  await send(tenantId, "POST", "", data);
  await send(tenantId, "POST", "/search", { q: name });
  await send(tenantId, "POST", "/lookup", { docType: "dni", docNumber: "44556500" });
  for (const spy of spies) spy.mockRestore();
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.join("\n")).not.toMatch(/Secreto|44556/);
});

describe("the name for a register of TicketYa", () => {
  const erp = new ErpCatalog(ctx, { ...env, ERP_SERVICE_SECRET: "secret", ERP_ENV: "development" });
  const ask = (tenantId: string, docNumber: string) =>
    erp.customerName("secret", { tenantId, docType: docNumber.length === 8 ? "dni" : "ruc", docNumber });

  it("comes from the customers of that business first, and then from the service", async () => {
    const [mine, other] = [await createTenant(db), await createTenant(db)];
    await createCustomer(mine.tenantId);
    expect(await ask(mine.tenantId, "12345678")).toEqual({ status: "found", name: "P" });
    expect(await ask(other.tenantId, "12345678")).toEqual({ status: "found", name: "PERSONA DE PRUEBA 678" });
    expect(await ask(mine.tenantId, "12345404")).toEqual({ status: "not_found" });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await ask(mine.tenantId, "12345500")).toEqual({ status: "unavailable" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("12345500");
    log.mockRestore();
    await db
      .update(party)
      .set({ name: "N".repeat(250) })
      .where(eq(party.tenantId, mine.tenantId));
    expect(await ask(mine.tenantId, "12345678")).toEqual({ status: "found", name: "N".repeat(200) });
  });

  it("needs the shared secret and a whole request", async () => {
    const request = { tenantId: "t", docType: "dni", docNumber: "12345678" } as const;
    await expect(erp.customerName("wrong", request)).rejects.toThrow("Wrong ERP_SERVICE_SECRET");
    await expect(erp.customerName("secret", { ...request, docNumber: "1" })).rejects.toThrow();
  });
});
