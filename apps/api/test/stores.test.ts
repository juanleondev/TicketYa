import { env } from "cloudflare:workers";
import { createDb } from "@ticketya/db";
import type {
  AdminStore,
  PaymentMethodsResponse,
  PosBootstrapResponse,
  RegisterResponse,
  RegistersResponse,
  SaleNoteInput,
  SaleNotesResponse,
  SellerResponse,
  StoreResponse,
  StoresResponse,
} from "@ticketya/shared";
import { newId } from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import { setRegisterActive } from "../src/services/registers";
import { updateStore } from "../src/services/stores";
import { activateDevice, createOnboardedOwner, deviceFetch, signUp, TestClient } from "./helpers";

async function addStore(client: TestClient, json: object): Promise<AdminStore> {
  return (await client.json<StoreResponse>("/v1/admin/stores", { method: "POST", json }, 201)).store;
}

async function addRegister(client: TestClient, storeId: string, series: string) {
  const json = { storeId, name: `Caja ${series}`, series };
  return (await client.json<RegisterResponse>("/v1/admin/registers", { method: "POST", json }, 201)).register;
}

const patch = (client: TestClient, path: string, json: object) => client.fetch(path, { method: "PATCH", json });

/** Expects a Spanish `{ error }` with the status. */
async function expectError(response: Response, status: number, message: RegExp) {
  expect(response.status).toBe(status);
  expect((await response.json<{ error: string }>()).error).toMatch(message);
}

const auditActions = async (entityId: string) => {
  const { results } = await env.DB.prepare("SELECT action, data FROM audit_log WHERE entity_id = ? ORDER BY rowid")
    .bind(entityId)
    .all<{ action: string; data: string | null }>();
  return results;
};

describe("stores", () => {
  it("adds, edits and lists stores, keeping omitted fields and clearing empty ones", async () => {
    const { client } = await createOnboardedOwner();
    const north = await addStore(client, { name: " Norte ", address: "Av. Túpac Amaru 100", phone: "01 222 3333" });
    expect(north).toEqual({
      id: expect.any(String),
      name: "Norte",
      address: "Av. Túpac Amaru 100",
      phone: "01 222 3333",
      active: true,
    });

    const { store } = await client.json<StoreResponse>(`/v1/admin/stores/${north.id}`, {
      method: "PATCH",
      json: { address: "" },
    });
    expect(store).toEqual({ ...north, address: null });
    const { stores } = await client.json<StoresResponse>("/v1/admin/stores");
    expect(stores.map((s) => s.name)).toEqual(["Norte", "Tienda principal"]);

    // The audit log keeps the replaced values.
    const audit = await auditActions(north.id);
    expect(audit.map((row) => row.action)).toEqual(["create", "update"]);
    expect(JSON.parse(audit[1]?.data ?? "{}").before.address).toBe("Av. Túpac Amaru 100");
  });

  it("validates the input and refuses a second active store with the same name", async () => {
    const { client, onboarding } = await createOnboardedOwner();
    const post = (json: object) => client.fetch("/v1/admin/stores", { method: "POST", json });
    await expectError(await post({ name: "  " }), 400, /Dato inválido en "name"/);
    await expectError(await post({ name: "x".repeat(81) }), 400, /Dato inválido/);
    await expectError(await patch(client, `/v1/admin/stores/${onboarding.storeId}`, {}), 400, /inválido/);

    const north = await addStore(client, { name: "Norte" });
    // Also what a double click on "Crear tienda" sends.
    await expectError(await post({ name: "NORTE" }), 409, /ese nombre/);
    await expectError(
      await patch(client, `/v1/admin/stores/${onboarding.storeId}`, { name: "norte" }),
      409,
      /ese nombre/,
    );
    const both = await Promise.all([post({ name: "Sur" }), post({ name: "Sur" })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);

    // The name is free while its store is inactive, and then it cannot come back with it.
    await client.json(`/v1/admin/stores/${north.id}`, { method: "PATCH", json: { active: false } });
    await addStore(client, { name: "Norte" });
    await expectError(await patch(client, `/v1/admin/stores/${north.id}`, { active: true }), 409, /ese nombre/);
  });

  it("deactivates only stores without active registers, and never deletes them", async () => {
    const { client, onboarding } = await createOnboardedOwner();
    const north = await addStore(client, { name: "Norte" });
    const register = await addRegister(client, north.id, "NV02");
    const storePath = `/v1/admin/stores/${north.id}`;
    const registerPath = `/v1/admin/registers/${register.id}`;

    await expectError(await patch(client, storePath, { active: false }), 409, /tiene cajas activas/);
    await client.json(registerPath, { method: "PATCH", json: { active: false } });
    // Its device cannot be replaced meanwhile: the old one may still have notes to send.
    await expectError(await client.fetch(`${registerPath}/activate`, { method: "POST" }), 409, /está desactivada/);
    // Repeating the request changes nothing.
    for (let i = 0; i < 2; i++) {
      const { store } = await client.json<StoreResponse>(storePath, { method: "PATCH", json: { active: false } });
      expect(store.active).toBe(false);
    }
    const { stores } = await client.json<StoresResponse>("/v1/admin/stores");
    expect(stores.map((s) => [s.name, s.active])).toEqual([
      ["Norte", false],
      ["Tienda principal", true],
    ]);

    expect((await auditActions(north.id)).map((row) => row.action)).toEqual(["create", "deactivate"]);

    // An inactive store takes no registers, new or old.
    const create = { storeId: north.id, name: "Caja 3", series: "NV03" };
    await expectError(await client.fetch("/v1/admin/registers", { method: "POST", json: create }), 404, /Tienda/);
    await expectError(await patch(client, registerPath, { active: true }), 409, /"Norte" está desactivada/);

    await client.json(storePath, { method: "PATCH", json: { active: true } });
    const back = await client.json<RegisterResponse>(registerPath, { method: "PATCH", json: { active: true } });
    expect(back.register).toMatchObject({ active: true, storeId: north.id, series: "NV02" });
    expect((await auditActions(register.id)).map((row) => row.action)).toEqual(["deactivate", "reactivate"]);

    // The last active store stays, with or without active registers.
    await client.json(registerPath, { method: "PATCH", json: { active: false } });
    await client.json(storePath, { method: "PATCH", json: { active: false } });
    const mainPath = `/v1/admin/stores/${onboarding.storeId}`;
    await expectError(await patch(client, mainPath, { active: false }), 409, /única tienda activa/);
    await client.json(`/v1/admin/registers/${onboarding.registerId}`, { method: "PATCH", json: { active: false } });
    await expectError(await patch(client, mainPath, { active: false }), 409, /única tienda activa/);
  });

  it("never leaves an active register in an inactive store when both change at once", async () => {
    const { client, tenantId, userId } = await createOnboardedOwner();
    const db = createDb(env.DB);
    for (let i = 0; i < 5; i++) {
      const store = await addStore(client, { name: `Tienda ${i}` });
      const register = await addRegister(client, store.id, `R${i}A`);
      await setRegisterActive(db, tenantId, userId, register.id, false);
      await Promise.allSettled([
        updateStore(db, tenantId, userId, store.id, { active: false }),
        setRegisterActive(db, tenantId, userId, register.id, true),
        client.fetch("/v1/admin/registers", {
          method: "POST",
          json: { storeId: store.id, name: "Nueva", series: `R${i}B` },
        }),
      ]);
    }
    const broken = await env.DB.prepare(
      "SELECT count(*) AS n FROM register r JOIN store s ON s.id = r.store_id WHERE r.tenant_id = ? AND r.active = 1 AND s.deleted_at IS NOT NULL",
    )
      .bind(tenantId)
      .first<{ n: number }>();
    expect(broken?.n).toBe(0);
  });

  it("needs an admin session and hides other tenants' stores and registers", async () => {
    const { client, tenantId, onboarding } = await createOnboardedOwner();
    const other = await createOnboardedOwner();
    const paths = [`/v1/admin/stores/${onboarding.storeId}`, `/v1/admin/registers/${onboarding.registerId}`];
    for (const path of paths) {
      await expectError(await patch(other.client, path, { active: false }), 404, /no encontrada/);
      expect((await patch(new TestClient(), path, { active: false })).status).toBe(401);
    }
    await expectError(await patch(client, "/v1/admin/stores/missing", { name: "X" }), 404, /Tienda no encontrada/);
    await expectError(await patch(client, "/v1/admin/registers/missing", { active: true }), 404, /Caja no encontrada/);
    await expectError(await patch(client, paths[1] ?? "", {}), 400, /inválido/);
    expect((await new TestClient().fetch("/v1/admin/stores", { method: "POST", json: { name: "X" } })).status).toBe(
      401,
    );
    const { stores } = await other.client.json<StoresResponse>("/v1/admin/stores");
    expect(stores.map((s) => s.id)).toEqual([other.onboarding.storeId]);

    // A plain member (a seller) is not an admin.
    const member = await signUp("Seller");
    await env.DB.prepare(
      "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
    )
      .bind(crypto.randomUUID(), tenantId, member.userId, Date.now())
      .run();
    await member.client.json("/auth/organization/set-active", { method: "POST", json: { organizationId: tenantId } });
    for (const path of paths) expect((await patch(member.client, path, { active: false })).status).toBe(403);
    const create = await member.client.fetch("/v1/admin/stores", { method: "POST", json: { name: "X" } });
    expect(create.status).toBe(403);
  });
});

describe("registers of several stores", () => {
  async function setup() {
    const owner = await createOnboardedOwner();
    const { client } = owner;
    const north = await addStore(client, { name: "Norte", address: "Av. Túpac Amaru 100" });
    const register = await addRegister(client, north.id, "NV02");
    const token = await activateDevice(client, register.id);
    const { seller } = await client.json<SellerResponse>(
      "/v1/admin/sellers",
      { method: "POST", json: { name: "Ana", pin: "1234" } },
      201,
    );
    const { paymentMethods } = await client.json<PaymentMethodsResponse>("/v1/admin/payment-methods");
    const note = (number: number): SaleNoteInput => ({
      id: newId(),
      storeId: north.id,
      registerId: register.id,
      series: "NV02",
      number,
      sellerId: seller.id,
      customer: null,
      items: [{ id: newId(), productId: null, description: "Pipe", quantity: 1, unitPrice: 500, discount: 0 }],
      payments: [{ id: newId(), paymentMethodId: paymentMethods[0]?.id ?? "", amount: 500, reference: null }],
      discount: 0,
      issuedAt: new Date().toISOString(),
    });
    const push = (saleNotes: SaleNoteInput[]) =>
      deviceFetch(token, "/v1/pos/sale-notes", { method: "POST", json: { saleNotes } });
    return { ...owner, north, register, token, seller, note, push };
  }

  it("gives each register its store's data, and every seller to all of them", async () => {
    const { client, onboarding, north, token, seller } = await setup();
    const bootstrap = async (deviceToken: string) =>
      (await deviceFetch(deviceToken, "/v1/pos/bootstrap")).json<PosBootstrapResponse>();
    const first = await bootstrap(await activateDevice(client, onboarding.registerId));
    const second = await bootstrap(token);
    expect(first.store).toMatchObject({ id: onboarding.storeId, address: null });
    expect(second.store).toEqual({ id: north.id, name: "Norte", address: "Av. Túpac Amaru 100", phone: null });
    // A PIN works in every store.
    for (const { sellers } of [first, second]) expect(sellers.map((s) => s.id)).toEqual([seller.id]);
  });

  it("keeps syncing a register that was offline while its store changed", async () => {
    const { client, north, register, token, note, push } = await setup();
    const issuedOffline = [note(1), note(2)];
    await client.json(`/v1/admin/stores/${north.id}`, {
      method: "PATCH",
      json: { name: "Norte 2", address: "Jr. Nuevo 5" },
    });
    expect(await (await push(issuedOffline.slice(0, 1))).json()).toEqual({
      accepted: [issuedOffline[0]?.id],
      rejected: [],
    });

    // Register and store deactivated: the device still sends what it recorded, and nothing else works.
    const registerPath = `/v1/admin/registers/${register.id}`;
    const storePath = `/v1/admin/stores/${north.id}`;
    await client.json(registerPath, { method: "PATCH", json: { active: false } });
    await client.json(storePath, { method: "PATCH", json: { active: false } });
    expect(await (await push(issuedOffline)).json()).toEqual({
      accepted: issuedOffline.map((n) => n.id),
      rejected: [],
    });
    const movements = await deviceFetch(token, "/v1/pos/cash-movements", {
      method: "POST",
      json: { cashMovements: [] },
    });
    expect(movements.status).toBe(200);
    for (const path of ["/v1/pos/bootstrap", "/v1/pos/catalog", "/v1/pos/search?q=x", "/v1/files/logo"]) {
      expect((await deviceFetch(token, path)).status).toBe(403);
    }
    expect((await deviceFetch(token, "/v1/pos/companion/pair", { method: "POST" })).status).toBe(403);
    const history = await client.json<SaleNotesResponse>("/v1/admin/sale-notes");
    expect(history.saleNotes.map((n) => n.storeId)).toEqual([north.id, north.id]);

    // The same device works again once both are back.
    await client.json(storePath, { method: "PATCH", json: { active: true } });
    await client.json(registerPath, { method: "PATCH", json: { active: true } });
    expect((await deviceFetch(token, "/v1/pos/bootstrap")).status).toBe(200);
    const { registers } = await client.json<RegistersResponse>("/v1/admin/registers");
    expect(registers.find((r) => r.id === register.id)).toMatchObject({ lastNumber: 2, storeName: "Norte 2" });
  });
});

describe("0009_store_phone migration", () => {
  it("clears only the addresses that tickets did not print, and logs them", async () => {
    const withAddress = await createOnboardedOwner();
    const without = await createOnboardedOwner();
    await withAddress.client.json("/v1/admin/settings", { method: "PATCH", json: { address: "Av. Nueva 2" } });
    for (const { onboarding } of [withAddress, without]) {
      await env.DB.prepare("UPDATE store SET address = 'Av. Vieja 1' WHERE id = ?").bind(onboarding.storeId).run();
    }
    const migration = env.TEST_MIGRATIONS.find((m) => m.name.startsWith("0009"));
    const [, , ...dataSteps] = migration?.queries ?? [];
    expect(dataSteps).toHaveLength(2);
    for (const query of dataSteps) await env.DB.prepare(query).run();

    const addressOf = async ({ client }: { client: TestClient }) =>
      (await client.json<StoresResponse>("/v1/admin/stores")).stores[0]?.address;
    expect(await addressOf(withAddress)).toBeNull();
    expect(await addressOf(without)).toBe("Av. Vieja 1");
    const audit = await auditActions(withAddress.onboarding.storeId);
    expect(audit).toEqual([{ action: "clear_address", data: '{"address":"Av. Vieja 1"}' }]);
  });
});
