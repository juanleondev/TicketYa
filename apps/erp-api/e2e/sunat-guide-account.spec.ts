import { randomUUID } from "node:crypto";
import { RUC } from "../test/einvoicing/samples";
import { createCompany, errorOf, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/sunat-guide-account";
const clientId = "11111111-2222-3333-4444-555555555555";
const data = { clientId, clientSecret: "secreto+/==" };
const NONE = [404, "Todavía no registras tus credenciales de guías."];

test("the owner saves, reads, changes and deletes them, and never gets the secret back", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  expect(await errorOf(await owner.get(PATH))).toEqual(NONE);
  const saved = await owner.put(PATH, { data: { ...data, clientId: ` ${clientId} ` } });
  expect(saved.status()).toBe(200);
  const body = await saved.json();
  expect(body).toEqual({ sunatGuideAccount: { clientId, problem: null } });
  expect(await (await owner.get(PATH)).json()).toEqual(body);

  const other = { clientId: "otro-id-1", clientSecret: "otro-secreto" };
  const headers = { "Idempotency-Key": randomUUID() };
  const changed = { sunatGuideAccount: { clientId: "otro-id-1", problem: null } };
  expect(await (await owner.put(PATH, { headers, data: other })).json()).toEqual(changed);
  const again = await owner.put(PATH, { headers, data: other });
  expect(again.headers()["idempotency-replayed"]).toBe("true");
  expect(await again.json()).toEqual(changed);

  const log = await (await owner.get("/api/v1/audit-log")).text();
  expect(log.match(/sunat_guide_account\.updated/g)).toHaveLength(1);
  for (const secret of ["secreto+", "otro-secreto"]) expect(log).not.toContain(secret);

  expect((await owner.delete(PATH)).status()).toBe(200);
  expect(await errorOf(await owner.get(PATH))).toEqual(NONE);
  expect(await errorOf(await owner.delete(PATH))).toEqual(NONE);
});

test("rejects invalid data", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  for (const bad of [
    {},
    { clientId },
    { clientSecret: "x" },
    { ...data, clientId: "corto" },
    { ...data, clientId: "../../otra/ruta" },
    { ...data, clientSecret: "  " },
    { ...data, clientSecret: "con\nsalto" },
    { ...data, other: 1 },
  ]) {
    expect((await owner.put(PATH, { data: bad })).status()).toBe(400);
  }
  expect((await owner.get(PATH)).status()).toBe(404);
});

test("warns when the RUC of the company changes afterwards", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  await owner.put(PATH, { data });
  await owner.patch("/api/v1/company", { data: { ruc: RUC } });
  expect(await (await owner.get(PATH)).json()).toEqual({ sunatGuideAccount: { clientId, problem: "ruc_changed" } });
});

test("changes that arrive together leave one", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const ids = ["cliente-1", "cliente-2", "cliente-3"];
  const all = await Promise.all(ids.map((id) => owner.put(PATH, { data: { ...data, clientId: id } })));
  expect(all.map((response) => response.status())).toEqual([200, 200, 200]);
  expect(ids).toContain((await (await owner.get(PATH)).json()).sunatGuideAccount.clientId);
});

test("only the owner enters, and only to theirs", async ({ newClient, request }) => {
  const { tenantId, owner } = await createCompany(newClient);
  await owner.put(PATH, { data });
  for (const role of ["sales", "warehouse", "accountant"] as const) {
    const client = await newClient(tenantId, role);
    expect((await client.get(PATH)).status()).toBe(403);
    expect((await client.put(PATH, { data })).status()).toBe(403);
    expect((await client.delete(PATH)).status()).toBe(403);
  }
  expect((await request.get(PATH)).status()).toBe(401);
  const stranger = (await createCompany(newClient)).owner;
  expect((await stranger.get(PATH)).status()).toBe(404);
  expect((await stranger.delete(PATH)).status()).toBe(404);
  const nobody = await newClient(newTenantId(), "owner");
  expect((await nobody.put(PATH, { data })).status()).toBe(404);
  expect((await owner.get(PATH)).status()).toBe(200);
});
