import { env } from "cloudflare:workers";
import { erpSaleChecksSchema } from "@ticketya/contracts";
import { createDb } from "@ticketya/db";
import { newId } from "@ticketya/shared";
import { expect, it, vi } from "vitest";
import { listErpSales } from "../src/services/erp-sales";
import { activateDevice, createOnboardedOwner, deviceFetch } from "./helpers";

const HOUR = 3_600_000;
const db = createDb(env.DB);
const at = (ago: number) => new Date(Date.now() - ago).toISOString();

async function setUp() {
  const { client, tenantId, userId, onboarding } = await createOnboardedOwner();
  await env.DB.prepare("UPDATE tenant_settings SET erp_enabled_at = ? WHERE tenant_id = ?")
    .bind(Date.now() - HOUR, tenantId)
    .run();
  const token = await activateDevice(client, onboarding.registerId);
  const method = await env.DB.prepare("SELECT id FROM payment_method WHERE tenant_id = ? AND kind = 'cash'")
    .bind(tenantId)
    .first<{ id: string }>();
  let number = 0;
  const sell = async (ago: number) => {
    const id = newId();
    const saleNote = {
      id,
      storeId: onboarding.storeId,
      registerId: onboarding.registerId,
      series: "NV01",
      number: ++number,
      sellerId: userId,
      items: [{ id: newId(), productId: null, description: "Clavos", quantity: 1, unitPrice: 500, discount: 0 }],
      payments: [{ id: newId(), paymentMethodId: method?.id, amount: 500 }],
      discount: 0,
      issuedAt: at(ago),
    };
    await deviceFetch(token, "/v1/pos/sale-notes", { method: "POST", json: { saleNotes: [saleNote] } });
    // The delivery that follows the sync classifies it.
    await vi.waitFor(async () => {
      const row = await env.DB.prepare("SELECT delivery_hold, published_at FROM domain_event WHERE aggregate_id = ?")
        .bind(id)
        .first();
      expect(row?.published_at ?? row?.delivery_hold).toBeTruthy();
    });
    return id;
  };
  const voidSale = (id: string) =>
    client.json(`/v1/admin/sale-notes/${id}/void`, { method: "POST", json: { reason: "Prueba" } });
  const setEvent = (id: string, change: string) =>
    env.DB.prepare(`UPDATE domain_event SET ${change} WHERE aggregate_id = ?`).bind(id).run();
  const list = async (more: { from?: string; to?: string; after?: string; pageSize?: number } = {}) =>
    erpSaleChecksSchema.parse(await listErpSales(db, tenantId, { from: at(24 * HOUR), to: at(-HOUR), ...more }));
  return { tenantId, onboarding, sell, voidSale, setEvent, list };
}

it("lists the sales that are for the ERP, with where each one is", async () => {
  const { onboarding, sell, voidSale, setEvent, list } = await setUp();
  const review = await sell(3 * HOUR);
  const leftOut = await sell(2 * HOUR);
  await setEvent(leftOut, "delivery_hold = 'left_out'");
  const skipped = await sell(1.5 * HOUR);
  await setEvent(skipped, "delivery_hold = 'skipped'");
  const confirmed = await sell(0.5 * HOUR);
  await setEvent(confirmed, "confirmed_at = 1");
  await voidSale(confirmed);
  const pending = await sell(0.1 * HOUR);

  const { sales, next } = await list();
  expect(next).toBeNull();
  expect(sales.map(({ saleNoteId, delivery }) => [saleNoteId, delivery])).toEqual([
    [review, "review"],
    [confirmed, "confirmed"],
    [pending, "pending"],
  ]);
  expect(sales[1]).toMatchObject({
    ...{ series: "NV01", number: 4, total: 500, requestedDocument: null },
    store: { id: onboarding.storeId },
    void: { delivery: "pending" },
  });
  expect(sales[2]?.void).toBeNull();
});

it("gives once a sale that two people voided at the same time", async () => {
  const { sell, voidSale, list, tenantId } = await setUp();
  const id = await sell(0.5 * HOUR);
  await voidSale(id);
  await env.DB.prepare(
    "INSERT INTO domain_event (id, tenant_id, type, aggregate_id, payload, created_at) VALUES (?, ?, 'sale_note.voided', ?, '{}', 0)",
  )
    .bind(newId(), tenantId, id)
    .run();
  await env.DB.prepare(
    "UPDATE domain_event SET confirmed_at = 1 WHERE type = 'sale_note.voided' AND aggregate_id = ? AND created_at > 0",
  )
    .bind(id)
    .run();
  expect((await list()).sales).toMatchObject([{ saleNoteId: id, void: { delivery: "confirmed" } }]);
});

it("leaves out those from before the ERP that the delivery has not marked yet", async () => {
  const { sell, setEvent, list, tenantId } = await setUp();
  const id = await sell(0.5 * HOUR);
  await setEvent(id, "delivery_hold = NULL, next_delivery_at = NULL, confirmed_at = NULL");
  expect((await list()).sales).toHaveLength(1);
  await env.DB.prepare("UPDATE tenant_settings SET erp_enabled_at = ? WHERE tenant_id = ?")
    .bind(Date.now() + HOUR, tenantId)
    .run();
  expect((await list()).sales).toEqual([]);
  // Someone sent it by hand.
  await setEvent(id, "next_delivery_at = 1");
  expect((await list()).sales).toHaveLength(1);
});

it("gives them all in pages, also with the same time, and none of another range or business", async () => {
  const { sell, list, setEvent, tenantId } = await setUp();
  const ids = [await sell(0.5 * HOUR), await sell(0.4 * HOUR), await sell(0.3 * HOUR)];
  await env.DB.prepare("UPDATE sale_note SET issued_at = ? WHERE tenant_id = ?")
    .bind(Date.now() - 0.3 * HOUR, tenantId)
    .run();
  const other = await setUp();
  await other.sell(0.2 * HOUR);
  const seen: string[] = [];
  let after: string | undefined;
  do {
    const page = await list({ pageSize: 1, ...(after && { after }) });
    expect(page.sales).toHaveLength(1);
    seen.push(...page.sales.map(({ saleNoteId }) => saleNoteId));
    after = page.next ?? undefined;
  } while (after);
  expect(seen).toEqual([...ids].sort());
  expect((await list({ to: at(HOUR) })).sales).toEqual([]);
  // Without its event nobody would send it: it has to come out.
  await setEvent(ids[0] as string, "type = 'lost'");
  expect((await list()).sales).toHaveLength(3);
});
