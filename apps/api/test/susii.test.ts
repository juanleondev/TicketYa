import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createDb, schema } from "@ticketya/db";
import type {
  ConnectorsResponse,
  PosBootstrapResponse,
  PosLiveSearchResponse,
  SaveSusiiConnectorResponse,
  SusiiPreviewResponse,
} from "@ticketya/shared";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mapSusiiRow, numericFields, suggestFields } from "../src/connectors/susii";
import worker from "../src/index";
import { decryptSecret, encryptSecret } from "../src/lib/secret-box";
import { pullProducts } from "../src/services/catalog";
import { getConnector, startConnectorSync } from "../src/services/connectors";
import { findElsewhere } from "../src/services/elsewhere";
import { liveProducts, liveSearch } from "../src/services/live-search";
import type { IngestMessage } from "../src/types";
import { createFakeQueue } from "./fakes";
import { activateDevice, createOnboardedOwner, deviceFetch } from "./helpers";

const db = createDb(env.DB);
const TOKEN = "susii-token";

const row = (id: number, code: string, alias: string, name: string, price: string) => ({
  id,
  code,
  alias,
  name,
  buy_price: "1.00",
  selling_price: price,
  quantity: "3.000",
  min_quantity: "9.000",
  is_active: true,
});

/** In-memory Susii behind the global `fetch`. */
let catalog: ReturnType<typeof row>[];
let mode: "ok" | "hang" | "error";
let requests: URL[];

beforeEach(() => {
  catalog = [
    row(1, "ROD-018", "PR-1980", "Plumilla 18", "10.50"),
    row(2, "ROD-020", "PR-2041", "Plumilla 20", "28.00"),
    row(3, "ROD-104", "PR-3310", "Filtro de gasolina", "7.00"),
  ];
  mode = "ok";
  requests = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    requests.push(url);
    if (mode === "error") return new Response("boom", { status: 500 });
    if (mode === "hang") {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    }
    if (new Headers(init?.headers).get("authorization") !== `Token ${TOKEN}`)
      return new Response("{}", { status: 401 });
    const search = url.searchParams.get("search")?.toLowerCase();
    const code = url.searchParams.get("code");
    const matches = catalog.filter(
      (item) =>
        (!search || `${item.code} ${item.alias} ${item.name}`.toLowerCase().includes(search)) &&
        (!code || item.code === code),
    );
    const page = Number(url.searchParams.get("page") ?? 1);
    return Response.json({
      skipped_count: search !== undefined,
      page_size: 2,
      count: search === undefined ? matches.length : null,
      results: matches.slice(page * 2 - 2, page * 2 + (search === undefined ? 0 : 1)),
    });
  });
});
afterEach(() => vi.restoreAllMocks());

async function deliver(messages: IngestMessage[]) {
  const batch = createMessageBatch<IngestMessage>(
    "ticketya-ingest-dev",
    messages.map((body) => ({ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body })),
  );
  const ctx = createExecutionContext();
  await worker.queue(batch, env);
  await getQueueResult(batch, ctx);
}

const settings = { businessId: "1", priceField: "selling_price", stockField: "quantity", timeoutMs: 500 };

/** Owner connected to Susii, with its catalog already copied. */
async function connectedOwner() {
  const owner = await createOnboardedOwner();
  const { connector } = await owner.client.json<SaveSusiiConnectorResponse>("/v1/admin/connectors/susii", {
    method: "PUT",
    json: { ...settings, token: TOKEN },
  });
  const { queue, sent } = createFakeQueue();
  await startConnectorSync({ ...env, INGEST_QUEUE: queue }, db, await getConnector(db, owner.tenantId, connector.id));
  await deliver(sent);
  return { ...owner, connector };
}

async function search(tenantId: string, q: string) {
  const { queue, sent } = createFakeQueue();
  const tasks: Promise<unknown>[] = [];
  const result = await liveSearch({ ...env, INGEST_QUEUE: queue }, db, tenantId, q, (task) => tasks.push(task));
  await Promise.all(tasks);
  return { result, sent };
}

describe("secret box", () => {
  it("decrypts only with the same secret and context", async () => {
    const value = await encryptSecret("secret-a", "tenant-1", "hola ñ");
    expect(value).not.toContain("hola");
    expect(await decryptSecret("secret-a", "tenant-1", value)).toBe("hola ñ");
    expect(await decryptSecret("secret-a", "tenant-2", value)).toBeNull();
    expect(await decryptSecret("secret-b", "tenant-1", value)).toBeNull();
    expect(await decryptSecret("secret-a", "tenant-1", "plain")).toBeNull();
  });
});

describe("susii mapping", () => {
  it("lists numeric fields and never suggests a purchase price", () => {
    const fields = numericFields({
      id: 5,
      code: "123",
      buy_price: "1.00",
      prices: [{ id: 1, price: "2.50" }],
      stock: 4,
    });
    expect(fields).toEqual({ "prices.0.price": 2.5, stock: 4 });
    expect(suggestFields(Object.keys(fields))).toEqual({ price: "prices.0.price", stock: "stock" });
    expect(suggestFields(["weight"])).toEqual({ price: null, stock: null });
  });

  it("converts dollars to soles and skips prices it cannot convert", () => {
    const mapping = { priceField: "selling_price", stockField: "quantity", usdRate: null };
    const withRate = { ...mapping, usdRate: 3.755 };
    const base = row(1, "A", "B", "Item", "10.50");
    expect(mapSusiiRow(base, mapping)).toMatchObject({ input: { price: 1050, alias: "B", externalId: "1" }, stock: 3 });
    expect(mapSusiiRow({ ...base, currency_code: "USD" }, mapping)).toBeNull();
    expect(mapSusiiRow({ ...base, currency_code: "USD" }, withRate)?.input).toMatchObject({
      price: 3943,
      priceUsd: 1050,
    });
    expect(mapSusiiRow(base, withRate)?.input).toMatchObject({ price: 1050, priceUsd: null });
    expect(mapSusiiRow({ ...base, currency_code: "EUR" }, withRate)).toBeNull();
    expect(mapSusiiRow({ ...base, selling_price: null }, withRate)).toBeNull();
  });
});

describe("connecting susii", () => {
  it("previews a sample and rejects a wrong token", async () => {
    const { client } = await createOnboardedOwner();
    const preview = await client.json<SusiiPreviewResponse>("/v1/admin/connectors/susii/preview", {
      method: "POST",
      json: { businessId: "1", token: TOKEN },
    });
    expect(preview).toMatchObject({ suggestedPriceField: "selling_price", suggestedStockField: "quantity" });
    expect(preview.products[0]).toMatchObject({ code: "ROD-018", values: { selling_price: 10.5 } });

    const wrong = await client.fetch("/v1/admin/connectors/susii/preview", {
      method: "POST",
      json: { businessId: "1", token: "nope" },
    });
    expect(wrong.status).toBe(422);
    expect(await wrong.json()).toEqual({ error: expect.stringContaining("rechazó el token") });
  });

  it("stores the token encrypted, copies every page and retires the trial catalog", async () => {
    const { client, tenantId, connector, onboarding } = await connectedOwner();
    const stored = await getConnector(db, tenantId, connector.id);
    expect(stored.config).not.toContain(TOKEN);
    expect(JSON.stringify(connector)).not.toContain(TOKEN);

    const { products } = await pullProducts(db, tenantId, { cursor: 0, limit: 1000 });
    const copied = products.filter((item) => !item.deleted && item.sku?.startsWith("ROD-"));
    expect(copied.map((item) => [item.sku, item.alias, item.price])).toEqual([
      ["ROD-018", "PR-1980", 1050],
      ["ROD-020", "PR-2041", 2800],
      ["ROD-104", "PR-3310", 700],
    ]);
    const trial = await getConnector(db, tenantId, onboarding.connectorId);
    expect(trial.status).toBe("paused");

    // The purchase price can never become the price of the register.
    const purchase = await client.fetch("/v1/admin/connectors/susii", {
      method: "PUT",
      json: { ...settings, priceField: "buy_price" },
    });
    expect(purchase.status).toBe(422);

    // Settings can change without typing the token again, on the same connector.
    await client.json("/v1/admin/connectors/susii", { method: "PUT", json: { ...settings, timeoutMs: 3000 } });
    const { connectors } = await client.json<ConnectorsResponse>("/v1/admin/connectors");
    expect(connectors).toHaveLength(2);
    expect(connectors.find((item) => item.provider === "susii")?.live?.timeoutMs).toBe(3000);
  });
});

describe("live search", () => {
  it("announces the live source in the bootstrap only when Susii is connected", async () => {
    const plain = await createOnboardedOwner();
    const plainToken = await activateDevice(plain.client, plain.onboarding.registerId);
    const before = (await (await deviceFetch(plainToken, "/v1/pos/bootstrap")).json()) as PosBootstrapResponse;
    expect(before.liveSearch).toBeNull();
    const none = (await (
      await deviceFetch(plainToken, "/v1/pos/live-search?q=plumilla")
    ).json()) as PosLiveSearchResponse;
    expect(none).toEqual({ available: false, products: [] });

    const { client, onboarding } = await connectedOwner();
    const token = await activateDevice(client, onboarding.registerId);
    const after = (await (await deviceFetch(token, "/v1/pos/bootstrap")).json()) as PosBootstrapResponse;
    expect(after.liveSearch).toMatchObject({ source: "Susii", timeoutMs: 500 });
    expect(after.liveSearch?.copySyncedAt).not.toBeNull();
    const live = (await (await deviceFetch(token, "/v1/pos/live-search?q=PR-2041")).json()) as PosLiveSearchResponse;
    expect(live.products).toMatchObject([{ sku: "ROD-020", price: 2800, stock: 3 }]);
  });

  it("returns new products ready to sell and refreshes the copy", async () => {
    const { tenantId, connector } = await connectedOwner();
    const { cursor } = await pullProducts(db, tenantId, { cursor: 0, limit: 1000 });
    const unchanged = await search(tenantId, "plumilla");
    expect(unchanged.result.products).toHaveLength(2);
    expect(unchanged.sent).toEqual([]);

    catalog.push(row(4, "ROD-022", "PR-2077", "Plumilla 22", "32.00"));
    const second = catalog[1];
    if (second) second.selling_price = "30.00";
    const syncedAt = (await getConnector(db, tenantId, connector.id)).lastSyncAt;
    // Only the first page of the source is used, so search precisely.
    const added = await search(tenantId, "plumilla 22");
    const changed = await search(tenantId, "plumilla 20");
    expect(changed.result.products[0]?.price).toBe(3000);

    // The new product exists at once, so a sale note can reference it...
    const id = added.result.products[0]?.id ?? "";
    const stub = await db.query.product.findFirst({
      where: and(eq(schema.product.tenantId, tenantId), eq(schema.product.id, id)),
    });
    expect(stub).toMatchObject({ externalId: "4", version: 0 });
    // ...and registers pull it once the queue gives it a version.
    await deliver([...added.sent, ...changed.sent]);
    const delta = await pullProducts(db, tenantId, { cursor, limit: 1000 });
    expect(delta.products.map((item) => [item.sku, item.price]).sort()).toEqual([
      ["ROD-020", 3000],
      ["ROD-022", 3200],
    ]);
    expect(delta.products.find((item) => item.sku === "ROD-022")?.id).toBe(id);
    // A live refresh must not postpone the scheduled full sync.
    expect((await getConnector(db, tenantId, connector.id)).lastSyncAt).toEqual(syncedAt);
  });

  it("answers unavailable after the timeout, on errors and with an unreadable token", async () => {
    const { tenantId, connector } = await connectedOwner();
    mode = "hang";
    const startedAt = Date.now();
    expect((await search(tenantId, "plumilla")).result).toEqual({ available: false, products: [] });
    expect(Date.now() - startedAt).toBeLessThan(2000);
    mode = "error";
    expect((await search(tenantId, "plumilla")).result.available).toBe(false);
    mode = "ok";
    expect((await search(tenantId, "nothing like this")).result).toEqual({ available: true, products: [] });

    const stored = await getConnector(db, tenantId, connector.id);
    const config = JSON.parse(stored.config ?? "{}");
    config.susii.token = await encryptSecret("another-secret", tenantId, TOKEN);
    await db
      .update(schema.connector)
      .set({ config: JSON.stringify(config) })
      .where(eq(schema.connector.id, connector.id));
    requests = [];
    expect((await search(tenantId, "plumilla")).result.available).toBe(false);
    expect(requests).toEqual([]);
  });

  it("answers available when the matches have no price in soles", async () => {
    const { tenantId } = await connectedOwner();
    Object.assign(catalog[2] as object, { currency_code: "USD" });
    expect((await search(tenantId, "filtro")).result).toEqual({ available: true, products: [], skipped: 1 });
    // The next searches are not affected.
    expect((await search(tenantId, "plumilla")).result.products).toHaveLength(2);
  });

  it("sells products in dollars at the admin's exchange rate, live and in the copy", async () => {
    const { client, tenantId, connector } = await connectedOwner();
    Object.assign(catalog[2] as object, { currency_code: "USD", selling_price: "4.00" });
    const saveRate = (usdRate: number) =>
      client.fetch("/v1/admin/connectors/susii", { method: "PUT", json: { ...settings, usdRate } });
    expect((await saveRate(375)).status).toBe(400);
    expect((await saveRate(3.75)).status).toBe(200);

    const { result, sent } = await search(tenantId, "filtro");
    expect(result.products).toMatchObject([{ sku: "ROD-104", price: 1500, priceUsd: 400 }]);
    expect(result.skipped).toBeUndefined();
    await deliver(sent);
    const { products } = await pullProducts(db, tenantId, { cursor: 0, limit: 1000 });
    expect(products.find((item) => item.sku === "ROD-104")).toMatchObject({ price: 1500, priceUsd: 400 });

    // Another rate changes the price in soles only.
    await saveRate(3.8);
    expect((await getConnector(db, tenantId, connector.id)).config).toContain('"usdRate":3.8');
    expect((await search(tenantId, "filtro")).result.products).toMatchObject([{ price: 1520, priceUsd: 400 }]);
  });

  it("confirms known products by code, never another tenant's", async () => {
    const { tenantId } = await connectedOwner();
    const other = await connectedOwner();
    const { products } = await pullProducts(db, tenantId, { cursor: 0, limit: 1000 });
    const filter = products.find((item) => item.sku === "ROD-104");
    const third = catalog[2];
    if (third) third.selling_price = "8.00";
    const { queue } = createFakeQueue();
    const confirm = (tenant: string) =>
      liveProducts({ ...env, INGEST_QUEUE: queue }, db, tenant, [filter?.id ?? ""], () => {});
    expect((await confirm(tenantId)).products).toMatchObject([{ id: filter?.id, price: 800 }]);
    // Nothing to ask Susii about: "not confirmed", never "Susii does not have it".
    expect(await confirm(other.tenantId)).toEqual({ available: false, products: [] });
  });

  it("shows a partner's current price and stock, without what is sold out", async () => {
    const [mine, partner] = [await connectedOwner(), await connectedOwner()];
    const { code } = await mine.client.json<{ code: string }>(
      "/v1/admin/catalog-shares/invites",
      { method: "POST" },
      201,
    );
    await partner.client.json("/v1/admin/catalog-shares/accept", { method: "POST", json: { code } });
    const { products } = await pullProducts(db, mine.tenantId, { cursor: 0, limit: 1000 });
    const wiper = products.find((item) => item.sku === "ROD-020")?.id ?? "";
    const { queue } = createFakeQueue();
    const find = () => findElsewhere({ ...env, INGEST_QUEUE: queue }, db, mine.tenantId, wiper, () => {});

    const second = catalog[1];
    if (second) second.selling_price = "31.00";
    expect(await find()).toMatchObject([{ name: "Plumilla 20", price: 3100, stock: 3, match: "same" }]);
    // Its system does not answer: the saved price, with unknown stock.
    mode = "error";
    expect(await find()).toMatchObject([{ price: 2800, stock: null }]);
    mode = "ok";
    if (second) second.quantity = "0.000";
    expect(await find()).toEqual([]);
  });

  it("does not empty the copy when the price field disappears", async () => {
    const { tenantId, connector } = await connectedOwner();
    for (const item of catalog) Object.assign(item, { selling_price: undefined });
    const { queue, sent } = createFakeQueue();
    await expect(
      startConnectorSync({ ...env, INGEST_QUEUE: queue }, db, await getConnector(db, tenantId, connector.id)),
    ).rejects.toThrow("precio esperado");
    expect(sent).toEqual([]);
    expect((await search(tenantId, "plumilla")).result.available).toBe(false);
  });
});
