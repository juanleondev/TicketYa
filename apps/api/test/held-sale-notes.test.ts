import { env } from "cloudflare:workers";
import {
  type AdminRegister,
  type HeldSaleNotesResponse,
  type HeldSaleNotesSummary,
  newId,
  type PaymentMethodsResponse,
  type PosSaleNotesResponse,
  type RegistersResponse,
  type SaleNoteDetailResponse,
  type SaleNoteInput,
  type SaleNotesResponse,
  type SellerResponse,
} from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import { activateDevice, createOnboardedOwner, deviceFetch } from "./helpers";

const HELD = "/v1/admin/held-sale-notes";

/** A register whose number 1 was sold in two devices: `first` is a sale note and `repeated` is held. */
async function setup() {
  const owner = await createOnboardedOwner();
  const { client, onboarding } = owner;
  const token = await activateDevice(client, onboarding.registerId);
  const { seller } = await client.json<SellerResponse>(
    "/v1/admin/sellers",
    { method: "POST", json: { name: "Ana", pin: "1234" } },
    201,
  );
  const { paymentMethods } = await client.json<PaymentMethodsResponse>("/v1/admin/payment-methods");
  const cash = paymentMethods.find((method) => method.kind === "cash");
  if (!cash) throw new Error("No cash method");
  const buildNote = (number: number, amount: number, overrides: Partial<SaleNoteInput> = {}): SaleNoteInput => ({
    id: newId(),
    storeId: onboarding.storeId,
    registerId: onboarding.registerId,
    series: "NV01",
    number,
    sellerId: seller.id,
    items: [{ id: newId(), productId: null, description: "Codo", quantity: 2, unitPrice: amount / 2, discount: 0 }],
    payments: [{ id: newId(), paymentMethodId: cash.id, amount }],
    discount: 0,
    issuedAt: "2026-12-02T10:00:00-05:00",
    ...overrides,
  });
  const push = async (...saleNotes: SaleNoteInput[]) => {
    const response = await deviceFetch(token, "/v1/pos/sale-notes", { method: "POST", json: { saleNotes } });
    expect(response.status).toBe(200);
    return response.json<PosSaleNotesResponse>();
  };
  const first = buildNote(1, 1000);
  const repeated = buildNote(1, 3000, { note: "Entregar mañana", customer: { name: "Rosa" } });
  expect(await push(first)).toEqual({ accepted: [first.id], rejected: [] });
  expect(await push(repeated)).toEqual({ accepted: [], rejected: [], held: [{ id: repeated.id, discarded: false }] });

  const list = (state = "pending") => client.json<HeldSaleNotesResponse>(`${HELD}?state=${state}`);
  const sold = async () => (await client.json<SaleNotesResponse>("/v1/admin/sale-notes")).storeTotals[0]?.issuedTotal;
  const events = async (id: string) =>
    (
      await env.DB.prepare("SELECT count(*) AS n FROM domain_event WHERE aggregate_id = ?")
        .bind(id)
        .first<{ n: number }>()
    )?.n;
  const act = (id: string, action: "record" | "discard", json: unknown = {}) =>
    client.fetch(`${HELD}/${id}/${action}`, { method: "POST", json });
  return { ...owner, token, buildNote, push, first, repeated, list, sold, events, act };
}

describe("sales with a repeated number", () => {
  it("keeps the sale whole and apart: it counts nowhere and gives the ERP nothing", async () => {
    const { client, push, first, repeated, list, sold, events } = await setup();
    // The same sale again answers the same, and so does the one that has the number.
    expect(await push(repeated, first)).toEqual({
      accepted: [first.id],
      rejected: [],
      held: [{ id: repeated.id, discarded: false }],
    });

    const { total, saleNotes } = await list();
    expect(total).toBe(1);
    expect(saleNotes[0]).toMatchObject({
      id: repeated.id,
      series: "NV01",
      number: 1,
      sellerName: "Ana",
      customerName: "Rosa",
      note: "Entregar mañana",
      total: 3000,
      state: "pending",
      sameNumberId: first.id,
      recordedAs: null,
      items: [{ description: "Codo", quantity: 2, total: 3000 }],
      payments: [{ paymentMethodName: "Efectivo", amount: 3000 }],
    });
    expect(await client.json<HeldSaleNotesSummary>(`${HELD}/summary`)).toEqual({ pending: 1 });
    expect(await sold()).toBe(1000);
    expect(await events(repeated.id)).toBe(0);
    expect((await client.fetch(`/v1/admin/sale-notes/${repeated.id}`)).status).toBe(404);
  });

  it("records it once with a number of its own series, and leaves the register's counter alone", async () => {
    const { client, push, buildNote, repeated, list, sold, events, act } = await setup();
    const other = buildNote(1, 500);
    await push(other);
    const responses = await Promise.all([
      act(repeated.id, "record"),
      act(repeated.id, "record"),
      act(other.id, "record"),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);

    const { saleNote } = await client.json<SaleNoteDetailResponse>(`/v1/admin/sale-notes/${repeated.id}`);
    expect(saleNote).toMatchObject({
      series: "REP",
      total: 3000,
      issuedAt: "2026-12-02T15:00:00.000Z",
      note: "Entregar mañana Ticket impreso con el número NV01-00000001.",
    });
    const { saleNotes } = await list("recorded");
    expect(saleNotes.map((sale) => sale.recordedAs?.number).sort()).toEqual([1, 2]);
    expect(await sold()).toBe(4500);
    expect(await events(repeated.id)).toBe(1);
    expect((await list()).total).toBe(0);
    // The register learns it on its next sync, and keeps its own numbers.
    expect(await push(repeated)).toEqual({ accepted: [repeated.id], rejected: [] });
    const { registers } = await client.json<RegistersResponse>("/v1/admin/registers");
    expect(registers[0]?.lastNumber).toBe(1);
    expect((await act(repeated.id, "discard", { reason: "Repetida" })).status).toBe(409);
  });

  it("does not let a new register take the series of the recorded sales, nor uses one of a register", async () => {
    const { client, buildNote, push, repeated, act, onboarding } = await setup();
    const create = (series: string) =>
      client.fetch("/v1/admin/registers", {
        method: "POST",
        json: { storeId: onboarding.storeId, name: `Caja ${series}`, series },
      });
    expect((await create("REP")).status).toBe(201);
    await act(repeated.id, "record");
    const { saleNote } = await client.json<SaleNoteDetailResponse>(`/v1/admin/sale-notes/${repeated.id}`);
    expect(saleNote).toMatchObject({ series: "REP2", number: 1 });
    expect((await create("REP2")).status).toBe(409);
    const next = buildNote(1, 700, { note: "x".repeat(500) });
    await push(next);
    await act(next.id, "record");
    const second = await client.json<SaleNoteDetailResponse>(`/v1/admin/sale-notes/${next.id}`);
    expect(second.saleNote).toMatchObject({ series: "REP2", number: 2 });
    // What the ERP accepts; the whole note stays in the sale that was held.
    expect(second.saleNote.note).toHaveLength(500);
    expect(second.saleNote.note).toMatch(/NV01-00000001\.$/);
  });

  it("discards it with a reason, without erasing it, and it can still be recorded", async () => {
    const { push, repeated, list, sold, events, act } = await setup();
    expect((await act(repeated.id, "discard", { reason: " " })).status).toBe(400);
    expect((await act(repeated.id, "discard", { reason: "Se escribió dos veces" })).status).toBe(200);
    expect(await sold()).toBe(1000);
    expect(await events(repeated.id)).toBe(0);
    expect((await list("discarded")).saleNotes[0]).toMatchObject({
      total: 3000,
      state: "discarded",
      discardReason: "Se escribió dos veces",
      resolvedAt: expect.any(String),
      resolvedByName: expect.any(String),
    });
    expect(await push(repeated)).toEqual({
      accepted: [],
      rejected: [],
      held: [{ id: repeated.id, discarded: true }],
    });

    expect((await act(repeated.id, "record")).status).toBe(200);
    expect(await sold()).toBe(4000);
    expect(await push(repeated)).toEqual({ accepted: [repeated.id], rejected: [] });
  });

  it("is only of its business", async () => {
    const { repeated } = await setup();
    const other = await setup();
    expect((await other.act(repeated.id, "record")).status).toBe(404);
    expect((await other.act(repeated.id, "discard", { reason: "Repetida" })).status).toBe(404);
    expect((await other.list()).saleNotes.map((sale) => sale.id)).toEqual([other.repeated.id]);
  });
});

describe("last sync of a register", () => {
  it("is the last time its device had sent everything", async () => {
    const { client, token, onboarding } = await setup();
    const find = async (): Promise<AdminRegister | undefined> =>
      (await client.json<RegistersResponse>("/v1/admin/registers")).registers.find(
        (register) => register.id === onboarding.registerId,
      );
    expect((await find())?.lastSyncAt).toBeNull();
    // It says nothing while sales wait in the device, nor from one that does not tell.
    for (const query of ["", "?unsent=2"]) {
      expect((await deviceFetch(token, `/v1/pos/bootstrap${query}`)).status).toBe(200);
    }
    const before = Date.now();
    expect((await deviceFetch(token, "/v1/pos/bootstrap?unsent=0")).status).toBe(200);
    await expect.poll(async () => (await find())?.lastSyncAt).not.toBeNull();
    const at = (await find())?.lastSyncAt;
    expect(new Date(at ?? 0).getTime()).toBeGreaterThanOrEqual(before);
    // Another one right after does not write again.
    await deviceFetch(token, "/v1/pos/bootstrap?unsent=0");
    expect((await find())?.lastSyncAt).toBe(at);

    await activateDevice(client, onboarding.registerId);
    expect((await find())?.lastSyncAt).toBeNull();
  });
});
