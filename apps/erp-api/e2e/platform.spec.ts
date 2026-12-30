import { ACTING_AS_HEADER, actingAs, type Role } from "../src/lib/session";
import { createCompany, expect, newTenantId, sessionHeaders, test } from "./helpers";

test.describe("health", () => {
  test("answers without the database", async ({ request }) => {
    const response = await request.get("/api/health");
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("checks the database only for someone signed in", async ({ request, newClient }) => {
    expect((await request.get("/api/health?db=1")).status()).toBe(401);
    const client = await newClient(newTenantId(), "sales");
    const response = await client.get("/api/health?db=1");
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", database: "ok" });
  });
});

test.describe("sessions", () => {
  test("GET /me answers the session", async ({ newClient }) => {
    const tenantId = newTenantId();
    const client = await newClient(tenantId, "sales", "warehouse");
    expect(await (await client.get("/api/v1/me")).json()).toEqual({
      tenantId,
      user: { id: "user-sales-warehouse", name: "Rosa Peña" },
      roles: ["sales", "warehouse"],
    });
  });

  for (const path of [
    "me",
    "company",
    "company/logo",
    "branches",
    "warehouses",
    "igv-rates",
    "document-series",
    "audit-log",
    "unknown",
  ]) {
    test(`/v1/${path} needs a session`, async ({ request }) => {
      const response = await request.get(`/api/v1/${path}`);
      expect(response.status()).toBe(401);
      expect(await response.json()).toEqual({ error: "Inicia sesión para continuar." });
    });
  }

  for (const header of ["x", "{}", '{"tenantId":"","user":{"id":"u","name":""},"roles":["owner"]}', "%"]) {
    test(`rejects the session ${header}`, async ({ request }) => {
      const response = await request.get("/api/v1/me", { headers: { "x-erp-dev-session": header } });
      expect(response.status()).toBe(401);
    });
  }

  test("a screen opened by another user or in another business is refused, and saves nothing", async ({
    newClient,
  }) => {
    const { tenantId, owner, company } = await createCompany(newClient);
    const roles: Role[] = ["owner"];
    const header = (tenant: string, id: string) => ({
      [ACTING_AS_HEADER]: actingAs({ tenantId: tenant, user: { id, name: "" }, roles }),
    });
    for (const headers of [
      header(newTenantId(), "user-owner"),
      header(tenantId, "user-sales"),
      { [ACTING_AS_HEADER]: "x" },
    ]) {
      const response = await owner.patch("/api/v1/company", { headers, data: { legalName: "Otra" } });
      expect(response.status()).toBe(409);
      expect((await owner.get("/api/v1/company", { headers })).status()).toBe(409);
    }
    const same = await owner.get("/api/v1/company", { headers: header(tenantId, "user-owner") });
    expect(await same.json()).toEqual({ company });
  });

  test("the production configuration ignores development sessions", async ({ playwright }, info) => {
    const production = await playwright.request.newContext({
      baseURL: info.config.metadata.productionUrl,
      extraHTTPHeaders: sessionHeaders(newTenantId(), "owner"),
    });
    expect((await production.get("/api/health")).status()).toBe(200);
    expect((await production.get("/api/health?db=1")).status()).toBe(401);
    expect((await production.get("/api/v1/me")).status()).toBe(401);
    expect((await production.post("/api/v1/company", { data: {} })).status()).toBe(401);
    await production.dispose();
  });
});

test("unknown routes answer 404", async ({ request, newClient }) => {
  const owner = await newClient(newTenantId(), "owner");
  for (const response of [await request.get("/api/nothing"), await owner.get("/api/v1/nothing")]) {
    expect(response.status()).toBe(404);
    expect(await response.json()).toEqual({ error: "Recurso no encontrado." });
  }
});
