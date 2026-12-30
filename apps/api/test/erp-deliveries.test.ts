import { env } from "cloudflare:workers";
import { createDb } from "@ticketya/db";
import type { ErpDeliveriesResponse, ErpDeliverySummary } from "@ticketya/shared";
import { newId } from "@ticketya/shared";
import { describe, expect, it, vi } from "vitest";
import { getDeliverySummary, listDeliveries } from "../src/services/erp-deliveries";
import { activateDevice, countReads, createOnboardedOwner, deviceFetch, TestClient } from "./helpers";

const HOUR = 3_600_000;
const PATH = "/v1/admin/erp-deliveries";

async function setup(enabledAgo: number | null = HOUR) {
  const owner = await createOnboardedOwner();
  const { client, tenantId, onboarding } = owner;
  const enable = (ago: number | null) =>
    env.DB.prepare("UPDATE tenant_settings SET erp_enabled_at = ? WHERE tenant_id = ?")
      .bind(ago === null ? null : Date.now() - ago, tenantId)
      .run();
  await enable(enabledAgo);
  const token = await activateDevice(client, onboarding.registerId);
  const method = await env.DB.prepare("SELECT id FROM payment_method WHERE tenant_id = ? AND kind = 'cash'")
    .bind(tenantId)
    .first<{ id: string }>();
  let number = 0;
  const event = (saleNoteId: string, type = "sale_note.issued") =>
    env.DB.prepare("SELECT * FROM domain_event WHERE aggregate_id = ? AND type = ?").bind(saleNoteId, type).first<{
      id: string;
      delivery_hold: string | null;
      published_at: number | null;
      next_delivery_at: number | null;
    }>();
  /** Sold `ago` ms ago and received now. Waits until the delivery that follows the sync has run. */
  const sell = async (ago = 0) => {
    const id = newId();
    const saleNote = {
      id,
      storeId: onboarding.storeId,
      registerId: onboarding.registerId,
      series: "NV01",
      number: ++number,
      sellerId: owner.userId,
      items: [{ id: newId(), productId: null, description: "Clavos", quantity: 1, unitPrice: 500, discount: 0 }],
      payments: [{ id: newId(), paymentMethodId: method?.id, amount: 500 }],
      discount: 0,
      issuedAt: new Date(Date.now() - ago).toISOString(),
    };
    const response = await deviceFetch(token, "/v1/pos/sale-notes", {
      method: "POST",
      json: { saleNotes: [saleNote] },
    });
    expect(response.status).toBe(200);
    if (enabledAgo !== null) {
      await vi.waitFor(async () => {
        const row = await event(id);
        expect(row?.published_at ?? row?.delivery_hold).toBeTruthy();
      });
    }
    return { id, eventId: (await event(id))?.id as string };
  };
  const voidSale = (id: string) =>
    client.json(`/v1/admin/sale-notes/${id}/void`, { method: "POST", json: { reason: "Prueba" } });
  const list = (view = "pending") => client.json<ErpDeliveriesResponse>(`${PATH}?view=${view}`);
  const summary = () => client.json<ErpDeliverySummary>(`${PATH}/summary`);
  const post = (action: "resend" | "decide", json: unknown, status = 200) =>
    client.json<{ changed: number; error: string }>(`${PATH}/${action}`, { method: "POST", json }, status);
  const audits = async (action: string) =>
    (
      await env.DB.prepare("SELECT entity_id FROM audit_log WHERE tenant_id = ? AND action = ? AND user_id = ?")
        .bind(tenantId, action, owner.userId)
        .all<{ entity_id: string }>()
    ).results.map((row) => row.entity_id);
  return { ...owner, enable, sell, voidSale, event, list, summary, post, audits };
}

describe("undelivered sales", () => {
  it("lists what the ERP has not confirmed, and why", async () => {
    const { sell, voidSale, list, summary } = await setup();
    const [sent, failed, confirmed] = [await sell(), await sell(), await sell()];
    await voidSale(sent.id);
    await env.DB.batch([
      env.DB.prepare("UPDATE domain_event SET delivery_error = 'dead_letter' WHERE id = ?").bind(failed.eventId),
      env.DB.prepare("UPDATE domain_event SET confirmed_at = 1 WHERE id = ?").bind(confirmed.eventId),
    ]);
    const { total, deliveries } = await list();
    expect(total).toBe(3);
    expect(deliveries.map(({ kind, number, error }) => ({ kind, number, error }))).toEqual([
      { kind: "sale", number: 1, error: null },
      { kind: "sale", number: 2, error: "dead_letter" },
      { kind: "void", number: 1, error: null },
    ]);
    expect(deliveries[0]).toMatchObject({
      id: sent.eventId,
      saleNoteId: sent.id,
      series: "NV01",
      storeName: "Tienda principal",
      total: 500,
      saleNoteStatus: "voided",
      attempts: 1,
      canSend: false,
    });
    expect(deliveries[0]?.publishedAt).not.toBeNull();
    expect(await summary()).toEqual({ enabled: true, pending: 3, review: 0, attention: 1 });

    await env.DB.prepare("UPDATE domain_event SET delivery_attempts = 4 WHERE id = ?").bind(sent.eventId).run();
    expect((await summary()).attention).toBe(2);
  });

  it("sends pending ones again now, once per id, and leaves a trace", async () => {
    const { sell, event, post, audits } = await setup();
    const { id, eventId } = await sell();
    await env.DB.prepare(
      "UPDATE domain_event SET published_at = NULL, delivery_error = 'queue_failed', delivery_attempts = 4 WHERE id = ?",
    )
      .bind(eventId)
      .run();
    expect(await post("resend", { ids: [eventId, eventId] })).toEqual({ changed: 1 });
    await vi.waitFor(async () => expect((await event(id))?.published_at).toBeTypeOf("number"));
    expect(await audits("erp_resend")).toEqual([id]);
    // The retries start over: the next one is in an hour, not in days.
    const next = (await event(id))?.next_delivery_at as number;
    expect(next).toBeLessThan(Date.now() + 1.5 * HOUR);

    await env.DB.prepare("UPDATE domain_event SET confirmed_at = 1 WHERE id = ?").bind(eventId).run();
    expect((await post("resend", { ids: [eventId] }, 409)).error).toMatch(/ya cambiaron/);
  });
});

describe("sales from before the ERP", () => {
  it("sends one after the decision, with its void", async () => {
    const { sell, voidSale, event, list, summary, post, audits } = await setup();
    const late = await sell(2 * HOUR);
    await voidSale(late.id);
    expect((await list()).deliveries).toEqual([]);
    expect((await list("review")).deliveries).toMatchObject([
      { id: late.eventId, saleNoteStatus: "voided", canSend: true, nextAttemptAt: null },
    ]);
    expect(await summary()).toEqual({ enabled: true, pending: 0, review: 1, attention: 1 });

    expect(await post("decide", { ids: [late.eventId], send: true, from: "review" })).toEqual({ changed: 1 });
    for (const type of ["sale_note.issued", "sale_note.voided"]) {
      await vi.waitFor(async () => expect((await event(late.id, type))?.published_at).toBeTypeOf("number"));
    }
    expect(await audits("erp_send")).toEqual([late.id]);
    // Sent: it can no longer be left out.
    await post("decide", { ids: [late.eventId], send: false, from: "review" }, 409);
    await post("decide", { ids: [late.eventId], send: true, from: "review" }, 409);
  });

  it("leaves one out with its void, and sends both if someone changes their mind", async () => {
    const { sell, voidSale, event, list, post, audits } = await setup();
    const late = await sell(2 * HOUR);
    await post("decide", { ids: [late.eventId], send: false, from: "review" });
    await voidSale(late.id);
    await vi.waitFor(async () => expect((await event(late.id, "sale_note.voided"))?.delivery_hold).toBe("left_out"));
    expect((await list("review")).total).toBe(0);
    expect((await list("skipped")).deliveries.map(({ kind, canSend }) => ({ kind, canSend }))).toEqual([
      { kind: "void", canSend: false },
      { kind: "sale", canSend: true },
    ]);
    await post("resend", { ids: [late.eventId] }, 409);

    // A list loaded before that decision does not undo it.
    await post("decide", { ids: [late.eventId], send: true, from: "review" }, 409);
    expect((await event(late.id))?.delivery_hold).toBe("left_out");
    await post("decide", { ids: [late.eventId], send: true, from: "skipped" });
    for (const type of ["sale_note.issued", "sale_note.voided"]) {
      await vi.waitFor(async () => expect((await event(late.id, type))?.published_at).toBeTypeOf("number"));
    }
    expect(await audits("erp_skip")).toEqual([late.id]);
  });

  it("never sends one that was received before, whose void is shown", async () => {
    const { enable, sell, voidSale, list, event, post } = await setup(null);
    const old = await sell();
    await enable(-1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await voidSale(old.id);
    await vi.waitFor(async () => expect((await event(old.id, "sale_note.voided"))?.delivery_hold).toBe("skipped"));
    expect((await list("skipped")).deliveries).toMatchObject([{ kind: "void", saleNoteId: old.id, canSend: false }]);
    await post("decide", { ids: [old.eventId], send: true, from: "skipped" }, 409);
  });

  it("does not show the voids from before the ERP", async () => {
    const { enable, sell, voidSale, list, event } = await setup(null);
    const old = await sell();
    await voidSale(old.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await enable(0);
    await sell();
    await vi.waitFor(async () => expect((await event(old.id, "sale_note.voided"))?.delivery_hold).toBe("skipped"));
    expect((await list("skipped")).total).toBe(0);
  });

  it.each([true, false])("can still be decided if the ERP was disabled and enabled again (send: %s)", async (send) => {
    const { enable, sell, event, list, post } = await setup();
    const late = await sell(2 * HOUR);
    await enable(null);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await enable(0);
    await post("decide", { ids: [late.eventId], send, from: "review" });
    expect((await event(late.id))?.delivery_hold).toBe(send ? null : "left_out");
    if (send) return;
    // And that decision can still be changed.
    expect((await list("skipped")).deliveries).toMatchObject([{ id: late.eventId, canSend: true }]);
    await post("decide", { ids: [late.eventId], send: true, from: "skipped" });
  });

  it("reads the ones held, not the history of the business", async () => {
    const { tenantId, enable, sell, event, post } = await setup(null);
    const old = await sell();
    await env.DB.prepare(
      `INSERT INTO domain_event (id, tenant_id, type, aggregate_id, payload, created_at, delivery_hold)
       WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500)
       SELECT 'old' || i || ?1, ?1, 'sale_note.issued', ?2, '{}', 1, 'skipped' FROM n`,
    )
      .bind(tenantId, old.id)
      .run();
    await enable(HOUR);
    const [first, second] = [await sell(2 * HOUR), await sell(2 * HOUR)];
    for (const { id } of [first, second]) {
      await vi.waitFor(async () => expect((await event(id))?.delivery_hold).toBe("review"));
    }
    await post("decide", { ids: [first.eventId], send: false, from: "review" });
    const { DB, reads } = countReads(env.DB);
    const db = createDb(DB);
    expect(await getDeliverySummary(db, tenantId)).toMatchObject({ review: 1 });
    for (const view of ["review", "skipped"] as const) {
      expect((await listDeliveries(db, tenantId, { view, page: 1, pageSize: 50 })).total).toBe(1);
    }
    expect(reads()).toBeGreaterThan(0);
    expect(reads()).toBeLessThan(100);
  });

  it("applies only one of two opposite decisions made at once", async () => {
    const { client, sell, event } = await setup();
    const late = await sell(2 * HOUR);
    const decide = (send: boolean) =>
      client.fetch(`${PATH}/decide`, { method: "POST", json: { ids: [late.eventId], send, from: "review" } });
    const [send, skip] = await Promise.all([decide(true), decide(false)]);
    expect([send.status, skip.status].sort()).toEqual([200, 409]);
    expect((await event(late.id))?.delivery_hold).toBe(send.status === 200 ? null : "left_out");
  });
});

describe("access", () => {
  it("has nothing for a business without the ERP", async () => {
    const { client, sell, summary, post } = await setup(null);
    const { eventId } = await sell();
    expect(await summary()).toEqual({ enabled: false, pending: 0, review: 0, attention: 0 });
    await client.json(PATH, {}, 409);
    await post("resend", { ids: [eventId] }, 409);
    await post("decide", { ids: [eventId], send: true, from: "review" }, 409);
  });

  it("hides the sales of another business", async () => {
    const [mine, theirs] = [await setup(), await setup()];
    const own = await mine.sell(2 * HOUR);
    const other = await theirs.sell(2 * HOUR);
    expect((await mine.list("review")).deliveries.map((row) => row.id)).toEqual([own.eventId]);
    for (const action of ["resend", "decide"] as const) {
      // Not even next to one of its own.
      const json = {
        ids: [own.eventId, other.eventId],
        ...(action === "decide" ? { send: true, from: "review" } : {}),
      };
      expect((await mine.post(action, json, 404)).error).toBe("Venta no encontrada.");
    }
    expect((await theirs.event(other.id))?.delivery_hold).toBe("review");
    expect((await mine.event(own.id))?.delivery_hold).toBe("review");
  });

  it("needs an admin session and our own pages", async () => {
    const { client, tenantId, userId } = await setup();
    const requests: [string, RequestInit & { json?: unknown }][] = [
      [`${PATH}/summary`, {}],
      [PATH, {}],
      [`${PATH}/resend`, { method: "POST", json: { ids: ["x"] } }],
      [`${PATH}/decide`, { method: "POST", json: { ids: ["x"], send: true, from: "review" } }],
    ];
    for (const [path, init] of requests) {
      expect((await new TestClient().fetch(path, init)).status, path).toBe(401);
      if (init.method) {
        expect((await client.fetch(path, { ...init, headers: { origin: "https://other.test" } })).status).toBe(403);
      }
    }
    await env.DB.prepare("UPDATE member SET role = 'member' WHERE organization_id = ? AND user_id = ?")
      .bind(tenantId, userId)
      .run();
    for (const [path, init] of requests) expect((await client.fetch(path, init)).status, path).toBe(403);
  });

  it.each([
    ["resend", {}],
    ["resend", { ids: [] }],
    ["resend", { ids: Array.from({ length: 51 }, (_, n) => String(n)) }],
    ["decide", { ids: ["x"] }],
    ["decide", { ids: ["x"], send: "yes", from: "review" }],
    ["decide", { ids: ["x"], send: true }],
    ["decide", { ids: ["x"], send: false, from: "skipped" }],
  ] as const)("refuses a wrong %s request", async (action, json) => {
    const { post } = await setup();
    await post(action, json, 400);
  });

  it("refuses an unknown view", async () => {
    const { client } = await setup();
    expect((await client.fetch(`${PATH}?view=all`)).status).toBe(400);
  });
});
