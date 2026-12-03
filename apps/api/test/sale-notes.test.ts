import { env } from "cloudflare:workers";
import { createDb } from "@ticketya/db";
import { newId, type SaleNoteInput } from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import { pushSaleNotes } from "../src/services/sale-notes";
import { seedRegister, seedTenant } from "./seed";

const db = createDb(env.DB);

async function setup() {
  const { tenantId } = await seedTenant();
  const ids = await seedRegister(tenantId);
  const buildNote = (number: number): SaleNoteInput => ({
    id: newId(),
    storeId: ids.storeId,
    registerId: ids.registerId,
    series: "NV01",
    number,
    sellerId: ids.sellerId,
    items: [{ id: newId(), productId: null, description: "Unlisted item", quantity: 2, unitPrice: 750, discount: 0 }],
    payments: [{ id: newId(), paymentMethodId: ids.cashMethodId, amount: 1500 }],
    discount: 0,
    issuedAt: "2026-12-02T10:00:00-05:00",
  });
  return { tenantId, ids, buildNote };
}

describe("pushSaleNotes", () => {
  it("stores notes with items, payments and an issued event, and is idempotent", async () => {
    const { tenantId, ids, buildNote } = await setup();
    const note = buildNote(1);

    expect(await pushSaleNotes(db, tenantId, [note])).toEqual({ accepted: [note.id], rejected: [] });
    expect(await pushSaleNotes(db, tenantId, [note])).toEqual({ accepted: [note.id], rejected: [] });

    const stored = await env.DB.prepare("SELECT total, status FROM sale_note WHERE id = ?").bind(note.id).first();
    expect(stored).toEqual({ total: 1500, status: "issued" });
    const item = await env.DB.prepare("SELECT is_unlisted FROM sale_note_item WHERE sale_note_id = ?")
      .bind(note.id)
      .first();
    expect(item).toEqual({ is_unlisted: 1 });
    const register = await env.DB.prepare("SELECT last_number FROM register WHERE id = ?").bind(ids.registerId).first();
    expect(register).toEqual({ last_number: 1 });
    const events = await env.DB.prepare("SELECT count(*) AS n FROM domain_event WHERE aggregate_id = ?")
      .bind(note.id)
      .first();
    expect(events).toEqual({ n: 1 });
  });

  it("rejects a different note reusing the same series and number", async () => {
    const { tenantId, buildNote } = await setup();
    await pushSaleNotes(db, tenantId, [buildNote(7)]);
    const duplicate = buildNote(7);
    expect(await pushSaleNotes(db, tenantId, [duplicate])).toEqual({
      accepted: [],
      rejected: [{ id: duplicate.id, reason: "Series and number already used" }],
    });
  });

  it("rejects notes from registers of another tenant", async () => {
    const { buildNote } = await setup();
    const { tenantId: otherTenant } = await seedTenant();
    const note = buildNote(1);
    expect(await pushSaleNotes(db, otherTenant, [note])).toEqual({
      accepted: [],
      rejected: [{ id: note.id, reason: "Unknown register, store or series" }],
    });
  });
});
