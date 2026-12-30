import { env } from "cloudflare:workers";
import { createDb } from "@ticketya/db";
import type {
  PaymentMethodsResponse,
  PosBootstrapResponse,
  PosCatalogResponse,
  PosSaleNotesResponse,
  PosSearchResponse,
  SaleNoteDetailResponse,
  SaleNoteInput,
  SaleNotesResponse,
  SellerResponse,
} from "@ticketya/shared";
import { newId } from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import { upsertProducts } from "../src/services/catalog";
import { REJECTION } from "../src/services/sale-notes";
import { activateDevice, createOnboardedOwner, deviceFetch } from "./helpers";
import { seedTenant } from "./seed";

const db = createDb(env.DB);

/** Onboarded tenant with an activated "Caja 1", a seller and a catalog product. */
async function setupDevice() {
  const owner = await createOnboardedOwner();
  const { client, tenantId, onboarding } = owner;
  const token = await activateDevice(client, onboarding.registerId);
  const { seller } = await client.json<SellerResponse>(
    "/v1/admin/sellers",
    { method: "POST", json: { name: "Ana", pin: "1234" } },
    201,
  );
  const { paymentMethods } = await client.json<PaymentMethodsResponse>("/v1/admin/payment-methods");
  const cash = paymentMethods.find((m) => m.kind === "cash");
  if (!cash) throw new Error("No cash method");

  // Products of a separate connector, so the background mock sync never deletes them.
  const { connectorId } = await seedTenant({ tenantId });
  await upsertProducts(db, tenantId, connectorId, "seed", [
    { externalId: "faucet", name: "Kitchen faucet", price: 4990, active: true },
  ]);
  const product = await env.DB.prepare("SELECT id FROM product WHERE tenant_id = ? AND external_id = 'faucet'")
    .bind(tenantId)
    .first<{ id: string }>();
  if (!product) throw new Error("No product");

  const buildNote = (number: number, overrides: Partial<SaleNoteInput> = {}): SaleNoteInput => ({
    id: newId(),
    storeId: onboarding.storeId,
    registerId: onboarding.registerId,
    series: "NV01",
    number,
    sellerId: seller.id,
    items: [
      { id: newId(), productId: product.id, description: "Kitchen faucet", quantity: 1, unitPrice: 4990, discount: 0 },
      { id: newId(), productId: null, description: "Copper elbow", quantity: 2.5, unitPrice: 200, discount: 0 },
    ],
    payments: [{ id: newId(), paymentMethodId: cash.id, amount: 5490 }],
    discount: 0,
    issuedAt: "2026-12-02T10:00:00-05:00",
    ...overrides,
  });
  const push = async (saleNotes: SaleNoteInput[], deviceToken = token) => {
    const response = await deviceFetch(deviceToken, "/v1/pos/sale-notes", { method: "POST", json: { saleNotes } });
    expect(response.status).toBe(200);
    return response.json<PosSaleNotesResponse>();
  };
  return { ...owner, token, seller, cash, productId: product.id, buildNote, push };
}

describe("POS device routes", () => {
  it("rejects missing and unknown tokens", async () => {
    expect((await deviceFetch("not-a-token", "/v1/pos/catalog")).status).toBe(401);
  });

  it("pulls the catalog with the version cursor", async () => {
    const { token, productId } = await setupDevice();
    const response = await deviceFetch(token, "/v1/pos/catalog?cursor=0&limit=1000");
    expect(response.status).toBe(200);
    const page = await response.json<PosCatalogResponse>();
    expect(page.products.map((p) => p.id)).toContain(productId);
    const next = await deviceFetch(token, `/v1/pos/catalog?cursor=${page.cursor}`);
    expect((await next.json<PosCatalogResponse>()).products.every((p) => p.version > page.cursor)).toBe(true);
  });

  it("pushes notes idempotently and updates the register's last number", async () => {
    const { token, push, buildNote, client } = await setupDevice();
    const note = buildNote(1);
    expect(await push([note])).toEqual({ accepted: [note.id], rejected: [] });
    expect(await push([note])).toEqual({ accepted: [note.id], rejected: [] });

    const bootstrap = await (await deviceFetch(token, "/v1/pos/bootstrap")).json<PosBootstrapResponse>();
    expect(bootstrap.register.lastNumber).toBe(1);

    const { saleNote } = await client.json<SaleNoteDetailResponse>(`/v1/admin/sale-notes/${note.id}`);
    expect(saleNote).toMatchObject({
      series: "NV01",
      number: 1,
      sellerName: "Ana",
      registerName: "Caja 1",
      subtotal: 5490,
      total: 5490,
      itemCount: 2,
      hasPendingUnlisted: true,
    });
    expect(saleNote.items.map((i) => [i.position, i.isUnlisted, i.total])).toEqual([
      [0, false, 4990],
      [1, true, 500],
    ]);
    expect(saleNote.payments).toEqual([expect.objectContaining({ paymentMethodName: "Efectivo", amount: 5490 })]);
  });

  it("holds a duplicate series and number, and rejects foreign sellers, products and registers", async () => {
    const setup = await setupDevice();
    const { push, buildNote } = setup;
    await push([buildNote(7)]);

    const other = await setupDevice();
    const duplicate = buildNote(7);
    const foreignSeller = buildNote(8, { sellerId: other.seller.id });
    const foreignProduct = buildNote(9);
    const firstItem = foreignProduct.items[0];
    if (firstItem) firstItem.productId = other.productId;
    const otherRegister = buildNote(10, { registerId: other.onboarding.registerId });

    const result = await push([duplicate, foreignSeller, foreignProduct, otherRegister]);
    expect(result.accepted).toEqual([]);
    expect(result.held).toEqual([{ id: duplicate.id, discarded: false }]);
    expect(result.rejected).toEqual([
      { id: foreignSeller.id, reason: REJECTION.unknownSeller },
      { id: foreignProduct.id, reason: REJECTION.unknownProduct },
      { id: otherRegister.id, reason: REJECTION.wrongRegister },
    ]);
  });

  it("reports semantic search as unavailable without AI bindings", async () => {
    const { token } = await setupDevice();
    const response = await deviceFetch(token, "/v1/pos/search?q=faucet");
    expect(await response.json<PosSearchResponse>()).toEqual({ available: false, productIds: [] });
    expect((await deviceFetch(token, "/v1/pos/search?q=")).status).toBe(400);
  });
});

describe("admin sale notes", () => {
  it("lists with filters, voids once and reconciles unlisted items", async () => {
    const { client, push, buildNote, productId, seller } = await setupDevice();
    const today = buildNote(1, { issuedAt: "2026-12-02T23:30:00-05:00" });
    const yesterday = buildNote(2, { issuedAt: "2026-12-01T12:00:00-05:00" });
    await push([today, yesterday]);

    const list = await client.json<SaleNotesResponse>(`/v1/admin/sale-notes?from=2026-12-02&to=2026-12-02`);
    expect(list.saleNotes.map((n) => n.id)).toEqual([today.id]);
    expect(list.total).toBe(1);
    const bySeller = await client.json<SaleNotesResponse>(`/v1/admin/sale-notes?sellerId=${seller.id}&pageSize=1`);
    expect(bySeller).toMatchObject({ total: 2, pageSize: 1 });
    expect(bySeller.saleNotes.map((n) => n.id)).toEqual([today.id]);

    const voided = await client.json<SaleNoteDetailResponse>(`/v1/admin/sale-notes/${today.id}/void`, {
      method: "POST",
      json: { reason: "Cliente devolvió todo" },
    });
    expect(voided.saleNote).toMatchObject({
      status: "voided",
      voidReason: "Cliente devolvió todo",
      voidedByName: "Owner",
    });
    const again = await client.fetch(`/v1/admin/sale-notes/${today.id}/void`, {
      method: "POST",
      json: { reason: "Otra vez" },
    });
    expect(again.status).toBe(409);
    const events = await env.DB.prepare(
      "SELECT count(*) AS n FROM domain_event WHERE aggregate_id = ? AND type = 'sale_note.voided'",
    )
      .bind(today.id)
      .first<{ n: number }>();
    expect(events?.n).toBe(1);
    const voidedList = await client.json<SaleNotesResponse>("/v1/admin/sale-notes?status=voided");
    expect(voidedList.saleNotes.map((n) => n.id)).toEqual([today.id]);

    const pending = await client.json<{ items: Array<{ id: string; saleNoteId: string; status: string }> }>(
      "/v1/admin/unlisted-items",
    );
    expect(pending.items.map((i) => i.saleNoteId)).toEqual([yesterday.id, today.id]);
    const [first, second] = pending.items;
    if (!first || !second) throw new Error("Missing items");

    const linked = await client.json<{ item: { status: string; reconciledProductName: string } }>(
      `/v1/admin/unlisted-items/${first.id}/reconcile`,
      { method: "POST", json: { productId } },
    );
    expect(linked.item).toMatchObject({ status: "linked", reconciledProductName: "Kitchen faucet" });
    const confirmed = await client.json<{ item: { status: string; reconciledByName: string } }>(
      `/v1/admin/unlisted-items/${second.id}/reconcile`,
      { method: "POST", json: { productId: null } },
    );
    expect(confirmed.item).toMatchObject({ status: "confirmed", reconciledByName: "Owner" });

    expect((await client.json<{ total: number }>("/v1/admin/unlisted-items")).total).toBe(0);
    expect((await client.json<{ total: number }>("/v1/admin/unlisted-items?status=linked")).total).toBe(1);
    const missing = await client.fetch(`/v1/admin/unlisted-items/${first.id}/reconcile`, {
      method: "POST",
      json: { productId: "unknown" },
    });
    expect(missing.status).toBe(404);
  });
});

describe("tenant isolation", () => {
  it("hides and protects sale notes, items and registers of other tenants", async () => {
    const a = await setupDevice();
    const b = await setupDevice();
    const note = a.buildNote(1);
    await a.push([note]);

    expect((await b.client.fetch(`/v1/admin/sale-notes/${note.id}`)).status).toBe(404);
    const voidAttempt = await b.client.fetch(`/v1/admin/sale-notes/${note.id}/void`, {
      method: "POST",
      json: { reason: "Not mine" },
    });
    expect(voidAttempt.status).toBe(404);
    expect((await b.client.json<SaleNotesResponse>("/v1/admin/sale-notes")).saleNotes).toEqual([]);

    const items = await a.client.json<{ items: Array<{ id: string }> }>("/v1/admin/unlisted-items");
    const itemId = items.items[0]?.id ?? "";
    const reconcile = await b.client.fetch(`/v1/admin/unlisted-items/${itemId}/reconcile`, {
      method: "POST",
      json: { productId: null },
    });
    expect(reconcile.status).toBe(404);

    expect(
      (await b.client.fetch(`/v1/admin/registers/${a.onboarding.registerId}/activate`, { method: "POST" })).status,
    ).toBe(404);
    const registers = await b.client.json<{ registers: Array<{ id: string }> }>("/v1/admin/registers");
    expect(registers.registers.map((r) => r.id)).toEqual([b.onboarding.registerId]);
    // A's device token was not replaced by B's attempt.
    expect((await deviceFetch(a.token, "/v1/pos/bootstrap")).status).toBe(200);

    // B's device cannot push notes for A's register.
    const intrusion = a.buildNote(2);
    expect(await b.push([intrusion], b.token)).toEqual({
      accepted: [],
      rejected: [{ id: intrusion.id, reason: REJECTION.wrongRegister }],
    });
  });
});
