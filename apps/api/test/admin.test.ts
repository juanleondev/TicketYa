import { env } from "cloudflare:workers";
import type {
  ActivateRegisterResponse,
  AdminMeResponse,
  ConnectorsResponse,
  CreateConnectorResponse,
  PaymentMethodResponse,
  PaymentMethodsResponse,
  PosBootstrapResponse,
  RegisterResponse,
  RegistersResponse,
  SellerResponse,
  SellersResponse,
  SettingsResponse,
  StoresResponse,
} from "@ticketya/shared";
import { SELLER_EMAIL_DOMAIN, verifyPin } from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/lib/hash";
import { activateDevice, createOnboardedOwner, createOwner, deviceFetch, signUp, TestClient } from "./helpers";

describe("organization endpoints that delete data", () => {
  it.each(["remove-member", "leave"])("%s is not available and keeps the member", async (path) => {
    const { client, tenantId, userId } = await createOnboardedOwner();
    const { seller } = await client.json<SellerResponse>(
      "/v1/admin/sellers",
      { method: "POST", json: { name: "Luz", pin: "482913" } },
      201,
    );
    const response = await client.fetch(`/auth/organization/${path}`, {
      method: "POST",
      json: { memberIdOrEmail: seller.email, organizationId: tenantId },
    });
    expect(response.status).toBe(404);
    const { sellers } = await client.json<SellersResponse>("/v1/admin/sellers");
    expect(sellers.map((member) => member.id).sort()).toEqual([userId, seller.id].sort());
  });

  it("deletion is refused to the owner and keeps the business data", async () => {
    const { client, tenantId, onboarding } = await createOnboardedOwner();

    const response = await client.fetch("/auth/organization/delete", {
      method: "POST",
      json: { organizationId: tenantId },
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "ORGANIZATION_DELETION_DISABLED" });

    const { stores } = await client.json<StoresResponse>("/v1/admin/stores");
    expect(stores.map((store) => store.id)).toEqual([onboarding.storeId]);
    const { registers } = await client.json<RegistersResponse>("/v1/admin/registers");
    expect(registers.map((register) => register.id)).toEqual([onboarding.registerId]);
  });
});

describe("onboarding", () => {
  it("signs up, creates the organization and onboards the tenant with its defaults", async () => {
    const { client, tenantId, userId } = await createOwner("Rosa");

    const before = await client.json<AdminMeResponse>("/v1/admin/me");
    expect(before).toMatchObject({ tenantId, role: "owner", onboarded: false, user: { id: userId, name: "Rosa" } });
    expect((await client.fetch("/v1/admin/settings")).status).toBe(404);

    const onboarding = await client.json<{ storeId: string; registerId: string; connectorId: string }>(
      "/v1/admin/onboarding",
      { method: "POST", json: { businessName: "Ferretería Rosa", ruc: "", address: "Av. Perú 123" } },
      201,
    );
    expect((await client.json<AdminMeResponse>("/v1/admin/me")).onboarded).toBe(true);

    const { settings } = await client.json<SettingsResponse>("/v1/admin/settings");
    expect(settings).toMatchObject({
      businessName: "Ferretería Rosa",
      ruc: null,
      address: "Av. Perú 123",
      ticketWidth: "80",
      hasLogo: false,
      logoVersion: null,
    });

    const { stores } = await client.json<StoresResponse>("/v1/admin/stores");
    // No address of its own: tickets print the business one.
    expect(stores).toEqual([
      { id: onboarding.storeId, name: "Tienda principal", address: null, phone: null, active: true },
    ]);
    const { registers } = await client.json<RegistersResponse>("/v1/admin/registers");
    expect(registers).toEqual([
      expect.objectContaining({ id: onboarding.registerId, name: "Caja 1", series: "NV01", hasDevice: false }),
    ]);

    const { paymentMethods } = await client.json<PaymentMethodsResponse>("/v1/admin/payment-methods");
    expect(paymentMethods.map((m) => [m.name, m.kind, m.requiresReference, m.sortOrder])).toEqual([
      ["Efectivo", "cash", false, 0],
      ["Yape", "wallet", true, 1],
      ["Plin", "wallet", true, 2],
      ["Tarjeta", "card", false, 3],
      ["Transferencia", "transfer", true, 4],
    ]);

    const { connectors } = await client.json<ConnectorsResponse>("/v1/admin/connectors");
    expect(connectors).toEqual([
      expect.objectContaining({ id: onboarding.connectorId, type: "rest_api", provider: "mock", status: "active" }),
    ]);
    // The first sync was started right away.
    expect(connectors[0]?.lastRun).toMatchObject({ mode: "full" });
  });

  it("answers 409 when the tenant is already onboarded", async () => {
    const { client } = await createOnboardedOwner();
    const response = await client.fetch("/v1/admin/onboarding", { method: "POST", json: { businessName: "Again" } });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "El negocio ya está configurado." });
  });

  it("normalizes validation errors to { error }", async () => {
    const { client } = await createOwner();
    const response = await client.fetch("/v1/admin/onboarding", {
      method: "POST",
      json: { businessName: "", ruc: "123" },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: expect.stringContaining("Dato inválido") });
  });
});

describe("role enforcement", () => {
  it("starts a new sign-in session in the user's organization", async () => {
    const { email, onboarding } = await createOnboardedOwner();
    // A new device or a sign-in after the session expired.
    const fresh = new TestClient();
    await fresh.json("/auth/sign-in/email", { method: "POST", json: { email, password: "correct-horse-battery" } });
    const me = await fresh.json<AdminMeResponse>("/v1/admin/me");
    expect(me).toMatchObject({ tenantId: onboarding.tenantId, onboarded: true });
  });

  it("requires an active organization", async () => {
    const { client } = await signUp();
    expect((await client.fetch("/v1/admin/me")).status).toBe(403);
  });

  it("rejects members that are not owner or admin", async () => {
    const { tenantId } = await createOnboardedOwner();
    const seller = await signUp("Seller");
    await env.DB.prepare(
      "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
    )
      .bind(crypto.randomUUID(), tenantId, seller.userId, Date.now())
      .run();
    await seller.client.json("/auth/organization/set-active", {
      method: "POST",
      json: { organizationId: tenantId },
    });

    const response = await seller.client.fetch("/v1/admin/sale-notes");
    expect(response.status).toBe(403);
  });

  it("accepts admins", async () => {
    const { tenantId } = await createOnboardedOwner();
    const admin = await signUp("Admin");
    await env.DB.prepare(
      "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', ?)",
    )
      .bind(crypto.randomUUID(), tenantId, admin.userId, Date.now())
      .run();
    await admin.client.json("/auth/organization/set-active", { method: "POST", json: { organizationId: tenantId } });
    expect(await admin.client.json<AdminMeResponse>("/v1/admin/me")).toMatchObject({ role: "admin", tenantId });
  });
});

describe("settings", () => {
  it("updates fields partially and clears them with empty strings", async () => {
    const { client } = await createOnboardedOwner();
    const { settings } = await client.json<SettingsResponse>("/v1/admin/settings", {
      method: "PATCH",
      json: { ticketWidth: "58", ticketFooter: "Gracias por su compra", phone: "" },
    });
    expect(settings).toMatchObject({
      businessName: "Ferretería El Tornillo",
      ruc: "20123456789",
      phone: null,
      ticketWidth: "58",
      ticketFooter: "Gracias por su compra",
    });
  });

  it("uploads, serves and deletes the logo", async () => {
    const { client, tenantId, onboarding } = await createOnboardedOwner();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

    const form = new FormData();
    form.append("file", new File([png], "logo.png", { type: "image/png" }));
    const { settings } = await client.json<SettingsResponse>("/v1/admin/settings/logo", {
      method: "POST",
      body: form,
    });
    expect(settings.hasLogo).toBe(true);
    expect(settings.logoVersion).toMatch(/^\d+$/);
    expect(await env.FILES.head(`tenants/${tenantId}/logo`)).not.toBeNull();

    const asAdmin = await client.fetch("/v1/files/logo");
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await asAdmin.arrayBuffer())).toEqual(png);

    const token = await activateDevice(client, onboarding.registerId);
    const asDevice = await deviceFetch(token, "/v1/files/logo");
    expect(asDevice.status).toBe(200);
    await asDevice.arrayBuffer();

    const deleted = await client.json<SettingsResponse>("/v1/admin/settings/logo", { method: "DELETE" });
    expect(deleted.settings).toMatchObject({ hasLogo: false, logoVersion: null });
    expect((await client.fetch("/v1/files/logo")).status).toBe(404);
  });

  it("rejects logos of the wrong type", async () => {
    const { client } = await createOnboardedOwner();
    const form = new FormData();
    form.append("file", new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" }));
    const response = await client.fetch("/v1/admin/settings/logo", { method: "POST", body: form });
    expect(response.status).toBe(400);
  });
});

describe("registers and devices", () => {
  it("creates registers with unique uppercase series", async () => {
    const { client, onboarding } = await createOnboardedOwner();
    const { register } = await client.json<RegisterResponse>(
      "/v1/admin/registers",
      { method: "POST", json: { storeId: onboarding.storeId, name: "Caja 2", series: "nv02" } },
      201,
    );
    expect(register).toMatchObject({ series: "NV02", storeName: "Tienda principal", lastNumber: 0, hasDevice: false });

    const duplicate = await client.fetch("/v1/admin/registers", {
      method: "POST",
      json: { storeId: onboarding.storeId, name: "Caja 3", series: "NV01" },
    });
    expect(duplicate.status).toBe(409);

    const unknownStore = await client.fetch("/v1/admin/registers", {
      method: "POST",
      json: { storeId: "missing", name: "Caja 3", series: "NV03" },
    });
    expect(unknownStore.status).toBe(404);
  });

  it("activates a device, which can then bootstrap; re-activation revokes the old token", async () => {
    const { client, onboarding } = await createOnboardedOwner();
    const first = await client.json<ActivateRegisterResponse>(`/v1/admin/registers/${onboarding.registerId}/activate`, {
      method: "POST",
    });
    expect(first.deviceToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.register.hasDevice).toBe(true);
    const stored = await env.DB.prepare("SELECT device_token_hash FROM register WHERE id = ?")
      .bind(onboarding.registerId)
      .first<{ device_token_hash: string }>();
    expect(stored?.device_token_hash).toBe(await sha256Hex(first.deviceToken));

    await client.json<SellerResponse>("/v1/admin/sellers", { method: "POST", json: { name: "Ana", pin: "1234" } }, 201);

    const response = await deviceFetch(first.deviceToken, "/v1/pos/bootstrap");
    expect(response.status).toBe(200);
    const bootstrap = await response.json<PosBootstrapResponse>();
    expect(bootstrap.settings).toMatchObject({ businessName: "Ferretería El Tornillo", ruc: "20123456789" });
    expect(bootstrap.store).toEqual({
      id: onboarding.storeId,
      name: "Tienda principal",
      address: null,
      phone: null,
    });
    expect(bootstrap.register).toEqual({ id: onboarding.registerId, name: "Caja 1", series: "NV01", lastNumber: 0 });
    expect(bootstrap.paymentMethods).toHaveLength(5);
    expect(bootstrap.sellers.map((s) => s.name)).toEqual(["Ana"]);
    expect(await verifyPin("1234", bootstrap.sellers[0]?.pinHash ?? "")).toBe(true);
    expect(bootstrap.synonyms).toEqual([]);

    const second = await activateDevice(client, onboarding.registerId);
    expect((await deviceFetch(first.deviceToken, "/v1/pos/bootstrap")).status).toBe(401);
    expect((await deviceFetch(second, "/v1/pos/bootstrap")).status).toBe(200);
  });

  it("rejects devices of inactive registers", async () => {
    const { client, onboarding } = await createOnboardedOwner();
    const token = await activateDevice(client, onboarding.registerId);
    await env.DB.prepare("UPDATE register SET active = 0 WHERE id = ?").bind(onboarding.registerId).run();
    expect((await deviceFetch(token, "/v1/pos/bootstrap")).status).toBe(403);
  });
});

describe("team", () => {
  it("creates PIN-only sellers and sets the PIN of any member", async () => {
    const { client, userId } = await createOnboardedOwner("Owner");
    const { seller } = await client.json<SellerResponse>(
      "/v1/admin/sellers",
      { method: "POST", json: { name: "Luis", pin: "4321" } },
      201,
    );
    expect(seller).toMatchObject({ name: "Luis", role: "member", hasPin: true, pinOnly: true });
    expect(seller.email.endsWith(`@${SELLER_EMAIL_DOMAIN}`)).toBe(true);
    const account = await env.DB.prepare("SELECT count(*) AS n FROM account WHERE user_id = ?")
      .bind(seller.id)
      .first<{ n: number }>();
    expect(account?.n).toBe(0);

    const own = await client.json<SellerResponse>(`/v1/admin/sellers/${userId}/pin`, {
      method: "PUT",
      json: { pin: "999999" },
    });
    expect(own.seller).toMatchObject({ id: userId, role: "owner", hasPin: true, pinOnly: false });
    await client.json(`/v1/admin/sellers/${seller.id}/pin`, { method: "PUT", json: { pin: "1111" } });

    const { sellers } = await client.json<SellersResponse>("/v1/admin/sellers");
    expect(sellers.map((s) => [s.name, s.hasPin])).toEqual([
      ["Luis", true],
      ["Owner", true],
    ]);
    const hash = await env.DB.prepare("SELECT pin_hash FROM cashier_pin WHERE user_id = ?")
      .bind(seller.id)
      .first<{ pin_hash: string }>();
    expect(await verifyPin("1111", hash?.pin_hash ?? "")).toBe(true);

    const invalid = await client.fetch(`/v1/admin/sellers/${seller.id}/pin`, { method: "PUT", json: { pin: "12" } });
    expect(invalid.status).toBe(400);
    const stranger = await client.fetch("/v1/admin/sellers/not-a-member/pin", { method: "PUT", json: { pin: "1234" } });
    expect(stranger.status).toBe(404);
  });
});

describe("payment methods and connectors", () => {
  it("adds and disables payment methods", async () => {
    const { client } = await createOnboardedOwner();
    const { paymentMethod } = await client.json<PaymentMethodResponse>(
      "/v1/admin/payment-methods",
      { method: "POST", json: { name: "Crédito", kind: "other" } },
      201,
    );
    expect(paymentMethod).toMatchObject({ sortOrder: 5, active: true, requiresReference: false });
    const updated = await client.json<PaymentMethodResponse>(`/v1/admin/payment-methods/${paymentMethod.id}`, {
      method: "PATCH",
      json: { active: false },
    });
    expect(updated.paymentMethod.active).toBe(false);
  });

  it("creates an agent connector and returns its token once", async () => {
    const { client } = await createOnboardedOwner();
    const created = await client.json<CreateConnectorResponse>(
      "/v1/admin/connectors",
      { method: "POST", json: { type: "sqlserver_agent", name: "SQL Server tienda" } },
      201,
    );
    expect(created.agentToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.connector).toMatchObject({ type: "sqlserver_agent", provider: null, lastRun: null });

    const ingest = await deviceFetch(created.agentToken ?? "", `/v1/connectors/${created.connector.id}/ingest`, {
      method: "POST",
      json: { mode: "incremental", runId: crypto.randomUUID(), index: 0, products: [] },
    });
    expect(ingest.status).toBe(202);

    const sync = await client.fetch(`/v1/admin/connectors/${created.connector.id}/sync`, { method: "POST" });
    expect(sync.status).toBe(400);
  });
});
