import { createExecutionContext, createMessageBatch, createScheduledController, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { type Message, parseMessage } from "@ticketya/contracts";
import { createDb } from "@ticketya/db";
import { newId, type SaleNoteInput } from "@ticketya/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ERP_PROVIDER } from "../src/connectors";
import worker from "../src/index";
import { confirmDelivery, deliverSales, readDelivery } from "../src/services/erp-delivery";
import { pushSaleNotes, voidSaleNote } from "../src/services/sale-notes";
import { reconcileItem } from "../src/services/unlisted-items";
import { createFakeQueue } from "./fakes";
import { activateDevice, countReads, createOnboardedOwner, deviceFetch } from "./helpers";
import { seedRegister, seedTenant } from "./seed";

const db = createDb(env.DB);
const HOUR = 3_600_000;

afterEach(() => vi.restoreAllMocks());

interface Row {
  id: string;
  type: string;
  published_at: number | null;
  confirmed_at: number | null;
  delivery_hold: string | null;
  delivery_attempts: number;
  next_delivery_at: number | null;
  delivery_error: string | null;
}

/** A tenant whose ERP was enabled `enabledAgo` ms ago; null leaves it without the ERP. */
async function setup(enabledAgo: number | null = HOUR) {
  const { tenantId } = await seedTenant();
  const ids = await seedRegister(tenantId);
  await env.DB.prepare(
    "INSERT INTO tenant_settings (tenant_id, business_name, created_at, updated_at) VALUES (?, 'Demo', 0, 0)",
  )
    .bind(tenantId)
    .run();
  const enable = (ago: number | null) =>
    env.DB.prepare("UPDATE tenant_settings SET erp_enabled_at = ? WHERE tenant_id = ?")
      .bind(ago === null ? null : Date.now() - ago, tenantId)
      .run();
  await enable(enabledAgo);

  let number = 0;
  const sell = async (changes: Partial<SaleNoteInput> = {}): Promise<SaleNoteInput> => {
    number += 1;
    const note: SaleNoteInput = {
      id: newId(),
      storeId: ids.storeId,
      registerId: ids.registerId,
      series: "NV01",
      number,
      sellerId: ids.sellerId,
      items: [{ id: newId(), productId: null, description: "Clavos", quantity: 2, unitPrice: 750, discount: 0 }],
      payments: [{ id: newId(), paymentMethodId: ids.cashMethodId, amount: 1500 }],
      discount: 0,
      issuedAt: new Date().toISOString(),
      ...changes,
    };
    expect(await pushSaleNotes(db, tenantId, [note])).toEqual({ accepted: [note.id], rejected: [] });
    return note;
  };
  const voidSale = (note: SaleNoteInput) =>
    voidSaleNote(db, tenantId, ids.sellerId, note.id, "Se equivocó de producto");

  const { queue, sent } = createFakeQueue<Message>();
  const deliver = (SALES_QUEUE = queue) => deliverSales({ DB: env.DB, SALES_QUEUE }, db, tenantId);
  const events = async (note: SaleNoteInput) => {
    const { results } = await env.DB.prepare(
      "SELECT * FROM domain_event WHERE aggregate_id = ? ORDER BY created_at, id",
    )
      .bind(note.id)
      .all<Row>();
    return results as [Row, ...Row[]];
  };
  /** Lets the wait of every event end. */
  const passTime = () =>
    env.DB.prepare("UPDATE domain_event SET next_delivery_at = 1 WHERE tenant_id = ? AND next_delivery_at IS NOT NULL")
      .bind(tenantId)
      .run();
  return { tenantId, ids, enable, sell, voidSale, queue, sent, deliver, events, passTime };
}

const types = (messages: Message[]) => messages.map((message) => message.type).sort();

describe("messages", () => {
  it.each(["boleta", "factura", null, undefined] as const)("carries the document asked for: %s", async (document) => {
    const { sell, deliver, sent } = await setup();
    // Wrong data does not reject the sale: the ERP decides what to do with it.
    await sell({ requestedDocument: document, customer: { docType: "ruc", docNumber: "123", name: null } });
    await deliver();
    expect(sent[0]?.data).toMatchObject({ requestedDocument: document ?? null, customer: { docNumber: "123" } });
  });

  it("sends the whole sale as the contract says", async () => {
    const { tenantId, ids, sell, deliver, sent, events } = await setup();
    const erpProduct = newId();
    const products = { erp: newId(), other: newId() };
    const { connector_id } = (await env.DB.prepare("SELECT id AS connector_id FROM connector WHERE tenant_id = ?")
      .bind(tenantId)
      .first<{ connector_id: string }>()) as { connector_id: string };
    const erpConnector = newId();
    const insertProduct =
      "INSERT INTO product (id, tenant_id, connector_id, external_id, name, price, search_text, version, created_at, updated_at) VALUES (?, ?, ?, ?, 'Taladro', 25990, 'taladro', 1, 0, 0)";
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO connector (id, tenant_id, name, type, config, status, created_at, updated_at) VALUES (?, ?, 'ERP', 'rest_api', ?, 'active', 0, 0)",
      ).bind(erpConnector, tenantId, JSON.stringify({ provider: ERP_PROVIDER, revision: 0 })),
      env.DB.prepare(insertProduct).bind(products.erp, tenantId, erpConnector, erpProduct),
      env.DB.prepare(insertProduct).bind(products.other, tenantId, connector_id, "SKU-1"),
    ]);
    const item = (productId: string | null, quantity: number, unitPrice: number, discount: number) => ({
      id: newId(),
      productId,
      description: "Ítem",
      quantity,
      unitPrice,
      discount,
    });
    const note = await sell({
      items: [item(products.erp, 1, 25_990, 990), item(products.other, 1.5, 333, 0), item(null, 2, 750, 0)],
      payments: [{ id: newId(), paymentMethodId: ids.cashMethodId, amount: 26_900, reference: "OP-1" }],
      discount: 100,
      customer: { docType: "ruc", docNumber: "123", name: "Empresa de Prueba" },
      note: "Entregar mañana",
    });

    await deliver();

    expect(sent).toHaveLength(1);
    const [message] = sent as [Message];
    expect(parseMessage(message)).toEqual(message);
    const [event] = await events(note);
    expect(message).toMatchObject({
      id: event.id,
      type: "sale_note.issued",
      version: 1,
      tenantId,
      data: {
        saleNoteId: note.id,
        store: { id: ids.storeId, name: "Main" },
        register: { id: ids.registerId, name: "Register 1" },
        seller: { id: ids.sellerId, name: "Seller" },
        customer: { docType: "ruc", docNumber: "123", name: "Empresa de Prueba" },
        requestedDocument: null,
        pricesIncludeIgv: true,
        items: [
          { source: "erp", productId: erpProduct, total: 25_000 },
          { source: "other", productId: null, quantity: 1.5, total: 500 },
          { source: "free_text", productId: null, total: 1500 },
        ],
        subtotal: 27_990,
        itemsDiscount: 990,
        discount: 100,
        total: 26_900,
        payments: [{ kind: "cash", methodName: "Cash", amount: 26_900, reference: "OP-1" }],
        note: "Entregar mañana",
      },
    });
    expect(event).toMatchObject({ delivery_attempts: 1, delivery_error: null });
    expect(event.published_at).not.toBeNull();
  });

  it("sends a sale and its void even when it was voided before anything was sent", async () => {
    const { ids, sell, voidSale, deliver, sent } = await setup();
    const note = await sell();
    await voidSale(note);
    await deliver();
    expect(types(sent)).toEqual(["sale_note.issued", "sale_note.voided"]);
    expect(sent.find((message) => message.type === "sale_note.voided")?.data).toMatchObject({
      saleNoteId: note.id,
      store: { id: ids.storeId, name: "Main" },
      reason: "Se equivocó de producto",
      saleWasSent: true,
      voidedBy: { id: ids.sellerId, name: "Seller" },
    });
  });

  it("sends a void although its sale could not be sent yet", async () => {
    const { sell, voidSale, deliver, sent, events } = await setup();
    const note = await sell();
    await env.DB.prepare("UPDATE sale_note SET total = 1 WHERE id = ?").bind(note.id).run();
    await voidSale(note);
    await deliver();
    expect(types(sent)).toEqual(["sale_note.voided"]);
    expect((await events(note))[0]).toMatchObject({ published_at: null, delivery_error: "invalid" });
  });
});

describe("delivery", () => {
  it("sends nothing for a tenant without the ERP", async () => {
    const { sell, voidSale, deliver, sent, events } = await setup(null);
    const note = await sell();
    await voidSale(note);
    await deliver();
    expect(sent).toEqual([]);
    for (const event of await events(note)) {
      expect(event).toMatchObject({ published_at: null, delivery_attempts: 0, next_delivery_at: null });
    }
  });

  it("only sends the sales of the tenant it was asked for", async () => {
    const [one, other] = [await setup(), await setup()];
    const [mine, theirs] = [await one.sell(), await other.sell()];
    await one.deliver();
    expect(one.sent.map((message) => message.tenantId)).toEqual([one.tenantId]);
    expect((await one.events(mine))[0].published_at).not.toBeNull();
    expect((await other.events(theirs))[0].published_at).toBeNull();
  });

  it("does not send an event again before its time", async () => {
    const { sell, deliver, sent } = await setup();
    await sell();
    await deliver();
    await deliver();
    expect(sent).toHaveLength(1);
  });

  it("repeats the same message when it stops between queueing and marking", async () => {
    const { tenantId, sell, deliver, queue, sent, events, passTime } = await setup();
    const note = await sell();
    // The queue takes the message and the database fails right after.
    const broken = Object.create(db, {
      update: {
        value: (...args: Parameters<typeof db.update>) => {
          if (sent.length > 0) throw new Error("Worker stopped");
          return db.update(...args);
        },
      },
    }) as typeof db;
    vi.spyOn(console, "error").mockImplementation(() => {});
    await deliverSales({ DB: env.DB, SALES_QUEUE: queue }, broken, tenantId);
    expect(sent).toHaveLength(1);
    expect((await events(note))[0].published_at).toBeNull();

    await passTime();
    await deliver();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect((await events(note))[0].delivery_attempts).toBe(1);
    expect((await events(note))[0].published_at).not.toBeNull();
  });

  it("keeps a sale the queue refused and sends it later", async () => {
    const { sell, deliver, sent, events, passTime } = await setup();
    const note = await sell();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const down = { sendBatch: () => Promise.reject(new Error("Queue down")) } as unknown as Queue<Message>;
    const before = Date.now();
    await deliver(down);
    const [failed] = await events(note);
    expect(failed).toMatchObject({ published_at: null, delivery_attempts: 1, delivery_error: "queue_failed" });
    expect((failed.next_delivery_at ?? 0) - before).toBeGreaterThanOrEqual(5 * 60_000);

    await passTime();
    await deliver();
    expect(sent).toHaveLength(1);
    expect((await events(note))[0]).toMatchObject({ delivery_attempts: 1, delivery_error: null });
  });

  it("counts the waits again once the queue is back", async () => {
    const { sell, deliver, events, passTime } = await setup();
    const note = await sell();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const down = { sendBatch: () => Promise.reject(new Error("Queue down")) } as unknown as Queue<Message>;
    const waits: number[] = [];
    for (const queue of [down, down, down, down, undefined, undefined, down]) {
      await passTime();
      const now = Date.now();
      await deliver(queue);
      waits.push(Math.round((((await events(note))[0].next_delivery_at ?? 0) - now) / 60_000));
    }
    expect(waits).toEqual([5, 20, 80, 320, 60, 240, 5]);
  });

  it("reads only the sales it sends, not the history of the business", async () => {
    const { tenantId, sell, deliver } = await setup();
    for (let n = 0; n < 40; n++) await sell();
    await deliver();
    for (let n = 0; n < 5; n++) await sell();
    const { DB: counting, reads } = countReads(env.DB);
    const { queue, sent } = createFakeQueue<Message>();
    await deliverSales({ DB: counting, SALES_QUEUE: queue }, createDb(counting), tenantId);
    expect(sent).toHaveLength(5);
    expect(reads()).toBeGreaterThan(0);
    expect(reads()).toBeLessThan(90);
  });

  it("sends the others when one sale cannot be built", async () => {
    const { sell, deliver, sent, events } = await setup();
    const [bad, good] = [await sell(), await sell()];
    vi.spyOn(console, "error").mockImplementation(() => {});
    await env.DB.prepare("UPDATE sale_note SET total = 1 WHERE id = ?").bind(bad.id).run();
    await deliver();
    expect(sent.map((message) => message.type === "sale_note.issued" && message.data.saleNoteId)).toEqual([good.id]);
    expect((await events(bad))[0]).toMatchObject({ published_at: null, delivery_error: "invalid" });
  });

  it("sends only a notice of a sale that does not fit in the queue, and gives the whole one when asked", async () => {
    const { tenantId, ids, sell, deliver, sent, events } = await setup();
    const note = await sell({
      items: Array.from({ length: 300 }, () => ({
        id: newId(),
        productId: null,
        description: "ñ".repeat(300),
        quantity: 1,
        unitPrice: 1,
        discount: 0,
      })),
      payments: [{ id: newId(), paymentMethodId: ids.cashMethodId, amount: 300 }],
    });
    await deliver();
    const [event] = await events(note);
    expect(sent).toMatchObject([
      { id: event.id, tenantId, type: "message.large", version: 1, data: { type: "sale_note.issued" } },
    ]);
    expect(event).toMatchObject({ published_at: expect.any(Number), delivery_error: null });

    const whole = parseMessage(await readDelivery(db, tenantId, event.id));
    expect(whole).toMatchObject({ id: event.id, type: "sale_note.issued", data: { saleNoteId: note.id, total: 300 } });
    expect(whole.type === "sale_note.issued" && whole.data.items).toHaveLength(300);
    expect(await readDelivery(db, "another-tenant", event.id)).toBeNull();
    expect(await readDelivery(db, tenantId, newId())).toBeNull();
  });

  it("sends every sale of a long queue once, also when two runs meet", async () => {
    const { sell, deliver, sent } = await setup();
    const ids: string[] = [];
    for (let n = 0; n < 60; n++) ids.push((await sell()).id);
    await Promise.all([deliver(), deliver()]);
    const delivered = sent.map((message) => (message.type === "sale_note.issued" ? message.data.saleNoteId : ""));
    expect(delivered.sort()).toEqual(ids.sort());
  });

  it("sends again what the ERP has not confirmed, less and less often, and stops once it does", async () => {
    const { sell, deliver, sent, events, passTime } = await setup();
    const note = await sell();
    const waits: number[] = [];
    for (let n = 0; n < 6; n++) {
      await passTime();
      const now = Date.now();
      await deliver();
      waits.push(Math.round((((await events(note))[0].next_delivery_at ?? 0) - now) / HOUR));
    }
    expect(waits).toEqual([1, 4, 16, 64, 168, 168]);
    expect(new Set(sent.map((message) => message.id)).size).toBe(1);

    await env.DB.prepare("UPDATE domain_event SET confirmed_at = 1 WHERE aggregate_id = ?").bind(note.id).run();
    await passTime();
    await deliver();
    expect(sent).toHaveLength(6);
  });

  it("stops with the confirmation of the ERP, which only counts for its own business", async () => {
    const { tenantId, sell, deliver, sent, events, passTime } = await setup();
    const notes = [await sell(), await sell(), await sell()] as const;
    await deliver();
    const ids = sent.slice(0, 2).map((message) => message.id);
    await confirmDelivery(db, "another-tenant", ids);
    await passTime();
    await deliver();
    expect(sent).toHaveLength(6);

    // More than fit in one statement of D1.
    await confirmDelivery(db, tenantId, [...Array.from({ length: 120 }, newId), ...ids]);
    const confirmed = (await Promise.all(notes.map(events))).map(([event]) => event.confirmed_at);
    expect(confirmed.filter((value) => value !== null)).toHaveLength(2);
    await confirmDelivery(db, tenantId, ids);
    expect((await Promise.all(notes.map(events))).map(([event]) => event.confirmed_at)).toEqual(confirmed);
    await passTime();
    await deliver();
    expect(sent).toHaveLength(7);
  });

  it("sends again what the ERP confirmed after the copy it was restored from", async () => {
    const { tenantId, sell, deliver, sent, events } = await setup();
    const [kept, lost] = [await sell(), await sell()];
    await deliver();
    const [before, after] = [(await events(kept))[0], (await events(lost))[0]];
    await confirmDelivery(db, tenantId, [before.id, after.id]);
    await env.DB.prepare("UPDATE domain_event SET confirmed_at = unixepoch('2026-12-29 04:29:59') * 1000 WHERE id = ?")
      .bind(before.id)
      .run();
    // The command of docs/erp/backups.md, with the time of the copy in UTC.
    await env.DB.prepare(
      "UPDATE domain_event SET confirmed_at = NULL, next_delivery_at = 1, delivery_attempts = 0 WHERE confirmed_at >= unixepoch('2026-12-29 04:30:00') * 1000",
    ).run();
    await deliver();
    expect(sent.slice(2).map((message) => message.id)).toEqual([after.id]);
  });
});

describe("links of free-text items", () => {
  it("sends each link as it was made, after its sale, with the product of the ERP", async () => {
    const { tenantId, ids, sell, deliver, sent } = await setup();
    const [erpConnector, erpProduct, own, other] = [newId(), newId(), newId(), newId()];
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO connector (id, tenant_id, name, type, config, status, created_at, updated_at) VALUES (?, ?, 'ERP', 'rest_api', ?, 'active', 0, 0)",
      ).bind(erpConnector, tenantId, JSON.stringify({ provider: ERP_PROVIDER, revision: 0 })),
      env.DB.prepare(
        "INSERT INTO product (id, tenant_id, connector_id, external_id, name, price, search_text, version, created_at, updated_at) VALUES (?, ?, ?, ?, 'Taladro', 25990, 'taladro', 1, 0, 0)",
      ).bind(own, tenantId, erpConnector, erpProduct),
      env.DB.prepare(
        "INSERT INTO product (id, tenant_id, connector_id, external_id, name, price, search_text, version, created_at, updated_at) SELECT ?, tenant_id, id, 'A1', 'Cable', 100, 'cable', 1, 0, 0 FROM connector WHERE tenant_id = ? AND type = 'sqlserver_agent'",
      ).bind(other, tenantId),
    ]);
    const note = await sell();
    const itemId = note.items[0]?.id ?? "";
    const link = (productId: string | null) => reconcileItem(db, tenantId, ids.sellerId, itemId, productId);
    // In the same millisecond, or almost.
    await link(own);
    await link(other);
    await link(null);
    await deliver();
    const links = sent.flatMap((message) => (message.type === "sale_note.item_linked" ? [message.data] : []));
    expect(sent).toHaveLength(4);
    links.sort((a, b) => (a.linkedAt < b.linkedAt ? -1 : 1));
    expect(links).toMatchObject([
      { saleNoteId: note.id, itemId, source: "erp", productId: erpProduct },
      { saleNoteId: note.id, itemId, source: "other", productId: null },
      { saleNoteId: note.id, itemId, source: "none", productId: null },
    ]);
    expect(new Set(links.map(({ linkedAt }) => linkedAt)).size).toBe(3);
  });

  it("follows its sale: waits with it, and is not sent if the sale never was", async () => {
    const { tenantId, ids, enable, sell, deliver, sent, events } = await setup(null);
    const old = await sell();
    await enable(-1000);
    await reconcileItem(db, tenantId, ids.sellerId, old.items[0]?.id ?? "", null);
    await deliver();
    expect((await events(old))[1]).toMatchObject({ type: "sale_note.item_linked", delivery_hold: "skipped" });
    expect(sent).toEqual([]);
  });
});

describe("sales from before the ERP", () => {
  it("leaves out a sale received before it was enabled, and its later void", async () => {
    const { enable, sell, voidSale, deliver, sent, events } = await setup(null);
    const old = await sell();
    await enable(-1000);
    await deliver();
    expect((await events(old))[0]).toMatchObject({ delivery_hold: "skipped", published_at: null });
    await voidSale(old);
    await deliver();
    expect((await events(old))[1]).toMatchObject({ type: "sale_note.voided", delivery_hold: "skipped" });
    expect(sent).toEqual([]);
  });

  it("classifies a history longer than one statement can change", async () => {
    const { tenantId, ids, enable, sell, deliver, sent } = await setup(null);
    const old = Date.now() - 10 * HOUR;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO sale_note (id, tenant_id, store_id, register_id, series, number, seller_id, subtotal, items_discount, discount, total, issued_at, received_at, created_at, updated_at) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2500) SELECT ?1 || i, ?1, ?2, ?3, 'OLD', i, ?4, 0, 0, 0, 0, ?5, ?5, ?5, ?5 FROM n",
      ).bind(tenantId, ids.storeId, ids.registerId, ids.sellerId, old),
      env.DB.prepare(
        "INSERT INTO domain_event (id, tenant_id, type, aggregate_id, payload, created_at) SELECT 'e' || id, tenant_id, 'sale_note.issued', id, '{}', created_at FROM sale_note WHERE tenant_id = ?",
      ).bind(tenantId),
    ]);
    await enable(HOUR);
    const note = await sell();
    await deliver();
    expect(sent.map((message) => message.type === "sale_note.issued" && message.data.saleNoteId)).toEqual([note.id]);
    const skipped = await env.DB.prepare(
      "SELECT count(*) AS n FROM domain_event WHERE tenant_id = ? AND delivery_hold = 'skipped'",
    )
      .bind(tenantId)
      .first();
    expect(skipped).toEqual({ n: 2500 });
  });

  it("holds a sale issued before and received later, with its void, for someone to decide", async () => {
    const { sell, voidSale, deliver, sent, events } = await setup();
    const late = await sell({ issuedAt: new Date(Date.now() - 2 * HOUR).toISOString() });
    await voidSale(late);
    await deliver();
    expect(sent).toEqual([]);
    const [issued, voided] = await events(late);
    expect(issued).toMatchObject({ delivery_hold: "review", next_delivery_at: null });
    expect(voided).toMatchObject({ delivery_hold: null, next_delivery_at: null });
  });

  it("still voids a sale that was sent when the void happened while the ERP was off", async () => {
    const { enable, sell, voidSale, deliver, sent } = await setup();
    const note = await sell();
    await deliver();
    await enable(null);
    await voidSale(note);
    await deliver();
    expect(types(sent)).toEqual(["sale_note.issued"]);
    await enable(0);
    await deliver();
    expect(types(sent)).toEqual(["sale_note.issued", "sale_note.voided"]);
  });
});

describe("dead-letter queue", () => {
  async function deadLetter(body: unknown) {
    const batch = createMessageBatch("ticketya-sales-dlq-dev", [{ id: "1", timestamp: new Date(), attempts: 1, body }]);
    const ctx = createExecutionContext();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await worker.queue(batch, env);
    return getQueueResult(batch, ctx);
  }

  it("notes the failure and keeps the event to send it again", async () => {
    const { sell, deliver, sent, events, passTime } = await setup();
    const note = await sell();
    await deliver();
    expect((await deadLetter(sent[0])).explicitAcks).toEqual(["1"]);
    expect((await events(note))[0]).toMatchObject({ delivery_error: "dead_letter", delivery_hold: null });
    await passTime();
    await deliver();
    expect(sent).toHaveLength(2);
    expect((await events(note))[0].delivery_error).toBeNull();
  });

  it("ignores a letter about an event of another tenant, already confirmed or unreadable", async () => {
    const { sell, deliver, sent, events } = await setup();
    const note = await sell();
    await deliver();
    await deadLetter({ ...sent[0], tenantId: "other" });
    expect((await deadLetter("text")).explicitAcks).toEqual(["1"]);
    await env.DB.prepare("UPDATE domain_event SET confirmed_at = 1 WHERE aggregate_id = ?").bind(note.id).run();
    await deadLetter(sent[0]);
    expect((await events(note))[0].delivery_error).toBeNull();
  });
});

describe("when it runs", () => {
  async function register() {
    const owner = await createOnboardedOwner();
    await env.DB.prepare("UPDATE tenant_settings SET erp_enabled_at = ? WHERE tenant_id = ?")
      .bind(Date.now() - HOUR, owner.tenantId)
      .run();
    const token = await activateDevice(owner.client, owner.onboarding.registerId);
    const method = await env.DB.prepare("SELECT id FROM payment_method WHERE tenant_id = ? AND kind = 'cash'")
      .bind(owner.tenantId)
      .first<{ id: string }>();
    const note = {
      id: newId(),
      storeId: owner.onboarding.storeId,
      registerId: owner.onboarding.registerId,
      series: "NV01",
      number: 1,
      sellerId: owner.userId,
      items: [{ id: newId(), productId: null, description: "Clavos", quantity: 1, unitPrice: 500, discount: 0 }],
      payments: [{ id: newId(), paymentMethodId: method?.id, amount: 500 }],
      discount: 0,
      issuedAt: new Date().toISOString(),
    };
    const sync = async () => {
      const response = await deviceFetch(token, "/v1/pos/sale-notes", { method: "POST", json: { saleNotes: [note] } });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ accepted: [note.id], rejected: [] });
    };
    const published = async (type: string) =>
      (
        await env.DB.prepare("SELECT published_at FROM domain_event WHERE aggregate_id = ? AND type = ?")
          .bind(note.id, type)
          .first<{ published_at: number | null }>()
      )?.published_at;
    return { ...owner, note, sync, published };
  }

  it("after a register syncs and after a void", async () => {
    const { client, note, sync, published } = await register();
    await sync();
    await vi.waitFor(async () => expect(await published("sale_note.issued")).toBeTypeOf("number"));
    await client.json(`/v1/admin/sale-notes/${note.id}/void`, { method: "POST", json: { reason: "Prueba" } });
    await vi.waitFor(async () => expect(await published("sale_note.voided")).toBeTypeOf("number"));
  });

  it("from the cron, for every tenant with the ERP", async () => {
    const [one, other, without] = [await setup(), await setup(), await setup(null)];
    const notes = [await one.sell(), await other.sell()] as const;
    const unsent = await without.sell();
    const { queue, sent } = createFakeQueue<Message>();
    const ctx = createExecutionContext();
    const waiting: Promise<unknown>[] = [];
    vi.spyOn(ctx, "waitUntil").mockImplementation((task) => void waiting.push(task));
    await worker.scheduled(createScheduledController(), { ...env, SALES_QUEUE: queue }, ctx);
    await Promise.all(waiting);
    const delivered = sent.map((message) => (message.type === "sale_note.issued" ? message.data.saleNoteId : ""));
    expect(delivered).toEqual(expect.arrayContaining(notes.map((note) => note.id)));
    expect(delivered).not.toContain(unsent.id);
  });
});
