import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import type { CatalogChangesRequest, CatalogLookupRequest, CatalogProduct, ErpService } from "@ticketya/contracts";
import { createDb, schema } from "@ticketya/db";
import type {
  AdminConnector,
  ConnectErpResponse,
  ConnectorsResponse,
  CreateConnectorResponse,
  PosBootstrapResponse,
  PosLiveSearchResponse,
  RegisterResponse,
  ResumeConnectorResponse,
  SaleNoteInput,
  SyncRunsResponse,
} from "@ticketya/shared";
import { and, desc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { pullProducts } from "../src/services/catalog";
import { getConnector, parseConfig, retryRestores, runScheduledSyncs } from "../src/services/connectors";
import { findElsewhere } from "../src/services/elsewhere";
import { dueErpSync } from "../src/services/erp-schedule";
import { pushSaleNotes } from "../src/services/sale-notes";
import type { IngestMessage } from "../src/types";
import { createFakeAi, createFakeQueue, createFakeVectorize } from "./fakes";
import { activateDevice, createOnboardedOwner, deviceFetch } from "./helpers";

const db = createDb(env.DB);
const MINUTE = 60_000;
/** Noon in Lima, tomorrow: always after the syncs that the test itself did. */
const NOON = new Date();
NOON.setUTCDate(NOON.getUTCDate() + 1);
NOON.setUTCHours(17, 0, 0, 0);

/** In-memory ERP. Its cursor is the position of the last change. */
let catalog: Array<CatalogProduct & { change: number }>;
let asked: CatalogChangesRequest[];
let looked: CatalogLookupRequest[];
let answer: "ok" | "down" | "other" | "loop" | "slow";
let pageSize: number;
let resumeFrom: string | undefined;

function put(id: string, values: Partial<CatalogProduct> = {}) {
  const before = catalog.find((item) => item.id === id);
  const change = Math.max(0, ...catalog.map((item) => item.change)) + 1;
  catalog = catalog.filter((item) => item.id !== id);
  catalog.push({
    id,
    sku: null,
    barcode: null,
    alias: null,
    name: "Producto",
    description: null,
    brand: null,
    category: null,
    unit: "Unidad",
    salePrice: 1000,
    salePriceUsd: null,
    active: true,
    stock: [],
    updatedAt: new Date().toISOString(),
    ...before,
    ...values,
    change,
  });
}

const erp = {
  async changes(secret: string, request: CatalogChangesRequest) {
    if (secret !== "erp-service-secret") throw new Error("Wrong ERP_SERVICE_SECRET");
    asked.push(request);
    if (answer === "down") throw new Error("Network connection lost.");
    if (answer === "other") return { hello: "world" };
    const pending = catalog.filter((item) => item.change > Number(request.cursor ?? 0));
    const products = pending.slice(0, pageSize);
    return {
      id: crypto.randomUUID(),
      type: "catalog.changes",
      version: 1,
      tenantId: request.tenantId,
      occurredAt: new Date().toISOString(),
      data: {
        // A cost that the ERP sent by mistake must not go further.
        products: products.map(({ change: _, ...item }) => ({ ...item, cost: 0.777 })),
        cursor: answer === "loop" ? "0" : String(products.at(-1)?.change ?? request.cursor ?? "0"),
        hasMore: answer === "loop" || pending.length > pageSize,
        ...(resumeFrom && { resumeFrom }),
      },
    };
  },
  async lookup(secret: string, request: CatalogLookupRequest) {
    if (secret !== "erp-service-secret") throw new Error("Wrong ERP_SERVICE_SECRET");
    looked.push(request);
    if (answer === "down") throw new Error("Network connection lost.");
    if (answer === "slow") await new Promise((resolve) => setTimeout(resolve, 3000));
    const products = catalog.filter((item) => request.productIds.includes(item.id));
    return {
      id: crypto.randomUUID(),
      type: "catalog.lookup",
      version: 1,
      tenantId: answer === "other" ? "another" : request.tenantId,
      occurredAt: new Date().toISOString(),
      data: { products: products.map(({ change: _, ...item }) => ({ ...item, cost: 0.777 })) },
    };
  },
};

const [HAMMER, SAW, DRILL] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()] as [
  string,
  string,
  string,
];

beforeEach(() => {
  catalog = [];
  asked = [];
  looked = [];
  answer = "ok";
  pageSize = 500;
  resumeFrom = undefined;
  put(HAMMER, { name: "Martillo", sku: "MAR-1", salePrice: 2500 });
  put(SAW, { name: "Sierra", salePrice: 3990 });
  put(DRILL, { name: "Taladro sin precio", salePrice: 0, active: false });
  const fake = createFakeQueue();
  sent = fake.sent;
  Object.assign(env, { ERP_CATALOG: erp, INGEST_QUEUE: fake.queue });
});
afterEach(() => vi.restoreAllMocks());

/** Messages that the API sent to the ingest queue and nobody processed yet. */
let sent: IngestMessage[];

async function deliver() {
  const batch = createMessageBatch<IngestMessage>(
    "ticketya-ingest-dev",
    sent.splice(0).map((body) => ({ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body })),
  );
  const ctx = createExecutionContext();
  await worker.queue(batch, env);
  await getQueueResult(batch, ctx);
}

const enable = (tenantId: string) =>
  env.DB.prepare("UPDATE tenant_settings SET erp_enabled_at = 1 WHERE tenant_id = ?").bind(tenantId).run();

/** Owner of a business with the ERP, whose sample catalog was already copied. */
async function setup() {
  const owner = await createOnboardedOwner();
  const { client, tenantId, onboarding } = owner;
  await enable(tenantId);
  await deliver();

  const connect = () => client.fetch("/v1/admin/connectors/erp", { method: "PUT" });
  const connected = async (): Promise<AdminConnector> => {
    const { connector } = await client.json<ConnectErpResponse>("/v1/admin/connectors/erp", { method: "PUT" });
    await deliver();
    asked = [];
    return connector;
  };
  const connectors = () => client.json<ConnectorsResponse>("/v1/admin/connectors");
  const erpConnector = () => getConnector(db, tenantId, `erp_${tenantId}`);
  const state = async () => parseConfig(await erpConnector())?.erp ?? {};
  const runs = async () =>
    db.query.syncRun.findMany({
      where: and(eq(schema.syncRun.tenantId, tenantId), eq(schema.syncRun.connectorId, `erp_${tenantId}`)),
      orderBy: [desc(schema.syncRun.startedAt), desc(schema.syncRun.id)],
    });
  /** What a register has after downloading everything. */
  const copy = async () => {
    const { products } = await pullProducts(db, tenantId, { cursor: 0, limit: 1000 });
    return new Map(products.filter((item) => !item.deleted).map((item) => [item.externalId, item]));
  };
  const told = () => (exports as unknown as { ErpService: ErpService }).ErpService.catalogChanged(SECRET, tenantId);
  /** What the cron does for this business at that time. */
  const cron = async (now: number) => {
    asked = [];
    // The other businesses of the tests are not due.
    await env.DB.prepare("UPDATE connector SET last_sync_at = ? WHERE tenant_id <> ?").bind(now, tenantId).run();
    await runScheduledSyncs(env, now);
    await deliver();
    return asked.map((request) => request.cursor);
  };
  /** As if the last full copy had been at that time. */
  const copiedAt = (time: number) =>
    env.DB.prepare(
      "UPDATE connector SET config = json_set(config, '$.erp.fullAt', ?, '$.erp.startedAt', ?) WHERE id = ?",
    )
      .bind(time, time, `erp_${tenantId}`)
      .run();
  return {
    ...owner,
    onboarding,
    connect,
    connected,
    connectors,
    erpConnector,
    state,
    runs,
    copy,
    told,
    cron,
    copiedAt,
  };
}

const SECRET = "erp-service-secret";

describe("using the catalog of the ERP", () => {
  it("replaces the previous source, only with products for sale and never with a cost", async () => {
    const { client, onboarding, connect, connectors, copy } = await setup();
    expect((await connectors()).erpAvailable).toBe(true);
    expect((await copy()).size).toBe(300);

    pageSize = 2;
    const response = await connect();
    expect(response.status).toBe(200);
    const { connector } = (await response.json()) as ConnectErpResponse;
    expect(connector).toMatchObject({ name: "ERP", provider: "erp", status: "active", live: null });
    expect(asked.map((request) => request.cursor)).toEqual([null, "2"]);
    await deliver();

    const products = await copy();
    expect([...products.keys()].sort()).toEqual([HAMMER, SAW, DRILL].sort());
    expect(products.get(HAMMER)).toMatchObject({ name: "Martillo", sku: "MAR-1", price: 2500, active: true });
    expect(products.get(DRILL)).toMatchObject({ active: false });
    expect(JSON.stringify([...products])).not.toContain("0.777");

    const { connectors: list } = await connectors();
    expect(list.find(({ id }) => id === onboarding.connectorId)?.status).toBe("paused");
    expect(list.find(({ id }) => id === connector.id)?.lastRun).toMatchObject({ status: "succeeded", received: 3 });
    // The screen that searches products says the same.
    const { products: found } = await client.json<{ products: Array<{ externalId: string }> }>(
      "/v1/admin/products?q=martillo",
    );
    expect(found.map(({ externalId }) => externalId)).toEqual([HAMMER]);
  });

  it("can be repeated, and is never created twice", async () => {
    const { connect, connected, connectors, copy } = await setup();
    const { id } = await connected();
    put(HAMMER, { salePrice: 2600 });
    expect((await connect()).status).toBe(200);
    await deliver();
    expect((await connectors()).connectors.filter(({ provider }) => provider === "erp").map((c) => c.id)).toEqual([id]);
    expect((await copy()).get(HAMMER)?.price).toBe(2600);
  });

  it("keeps the previous source when the ERP fails or has nothing to sell", async () => {
    const { onboarding, connect, connectors, copy, runs } = await setup();
    const before = await copy();
    const noAnswer = "El ERP no respondió. Inténtalo de nuevo en un momento.";
    const nothing = "El ERP no tiene productos con precio para vender. Regístralos primero.";
    for (const [kind, message] of [
      ["down", noAnswer],
      ["other", noAnswer],
      ["loop", noAnswer],
      ["ok", nothing],
    ] as const) {
      answer = kind;
      if (kind === "ok") catalog = catalog.filter((item) => item.id === DRILL);
      const response = await connect();
      expect([kind, response.status, await response.text()]).toEqual([kind, 422, expect.stringContaining(message)]);
      expect((await runs())[0]).toMatchObject({ status: "failed", error: message });
      await deliver();
    }
    expect(await copy()).toEqual(before);
    const list = (await connectors()).connectors;
    expect(list.find(({ id }) => id === onboarding.connectorId)?.status).toBe("active");
    expect(list.find(({ provider }) => provider === "erp")?.status).toBe("paused");
  });

  it("answers 409 without the ERP, without its Worker and while another sync runs", async () => {
    const { tenantId, connect, connectors } = await setup();
    await env.DB.prepare("UPDATE tenant_settings SET erp_enabled_at = null WHERE tenant_id = ?").bind(tenantId).run();
    expect((await connectors()).erpAvailable).toBe(false);
    expect((await connect()).status).toBe(409);
    await enable(tenantId);
    Object.assign(env, { ERP_CATALOG: undefined });
    expect((await connectors()).erpAvailable).toBe(false);
    expect((await connect()).status).toBe(409);
    Object.assign(env, { ERP_CATALOG: erp });

    expect(asked).toEqual([]);

    expect((await connect()).status).toBe(200);
    const busy = await connect();
    expect([busy.status, await busy.text()]).toEqual([409, expect.stringContaining("Ya hay una sincronización")]);
    await deliver();
    expect((await connect()).status).toBe(200);
  });

  it("drops what the previous source still had in the queue, also when it syncs during the switch", async () => {
    const { client, onboarding, connect, copy } = await setup();
    const sync = () => client.fetch(`/v1/admin/connectors/${onboarding.connectorId}/sync`, { method: "POST" });
    const changes = erp.changes.bind(erp);
    const spy = vi.spyOn(erp, "changes").mockImplementation(async (secret, request) => {
      expect((await sync()).status).toBe(202);
      return changes(secret, request);
    });
    expect((await connect()).status).toBe(200);
    spy.mockRestore();
    await deliver();
    expect([...(await copy()).keys()].sort()).toEqual([HAMMER, SAW, DRILL].sort());
    const { runs } = await client.json<SyncRunsResponse>(`/v1/admin/connectors/${onboarding.connectorId}/runs`);
    expect(runs[0]).toMatchObject({ status: "failed", error: "El conector se pausó antes de terminar." });
    expect((await sync()).status).toBe(409);
  });

  it("always leaves something to sell, and never both catalogs, when the copy is cut", async () => {
    const { connect, copy, connectors, cron } = await setup();
    const before = await copy();
    const { send } = env.INGEST_QUEUE;
    env.INGEST_QUEUE.send = async () => {
      throw new Error("Queue is down");
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await connect()).status).toBe(500);
    env.INGEST_QUEUE.send = send;
    expect(await copy()).toEqual(before);
    // The next cron finishes the switch.
    expect((await connectors()).connectors.find(({ provider }) => provider === "erp")?.status).toBe("active");
    expect(await cron(NOON.getTime())).toEqual([null]);
    expect((await copy()).size).toBe(3);
  });

  it("answers 401 without a session, and other businesses do not notice", async () => {
    const [one, two] = [await setup(), await setup()];
    const anonymous = await exports.default.fetch("https://app.test/api/v1/admin/connectors/erp", {
      method: "PUT",
      headers: { origin: "http://localhost:3000" },
    });
    expect(anonymous.status).toBe(401);
    await one.connected();
    expect((await two.connectors()).connectors.map(({ provider }) => provider)).toEqual(["mock"]);
    expect((await two.copy()).size).toBe(300);
    const foreign = await two.client.fetch(`/v1/admin/connectors/erp_${one.tenantId}/sync`, { method: "POST" });
    expect(foreign.status).toBe(404);
  });

  it("does not accept a second source next to it", async () => {
    const { client, connected } = await setup();
    await connected();
    const response = await client.fetch("/v1/admin/connectors", {
      method: "POST",
      json: { type: "sqlserver_agent", name: "Agente" },
    });
    expect([response.status, await response.text()]).toEqual([409, expect.stringContaining("viene del ERP")]);
  });

  it("gives way to Susii when the owner connects it, and can come back", async () => {
    const { client, tenantId, connect, connected, connectors, copy } = await setup();
    await connected();
    const row = { id: 1, code: "A", alias: null, name: "Plumilla", selling_price: "10.50", is_active: true };
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ skipped_count: false, page_size: 100, count: 1, results: [row] }),
    );
    const susii = { businessId: "1", token: "t", priceField: "selling_price", stockField: null, timeoutMs: 500 };
    const save = () => client.fetch("/v1/admin/connectors/susii", { method: "PUT", json: susii });
    const active = async () =>
      (await connectors()).connectors.filter(({ status }) => status === "active").map(({ provider }) => provider);

    // What the ERP still had in the queue does not come back, and its products stay until Susii's arrive.
    expect((await connect()).status).toBe(200);
    expect((await save()).status).toBe(200);
    expect((await copy()).size).toBe(3);
    await deliver();
    expect(await active()).toEqual(["susii"]);
    expect([...(await copy()).keys()]).toEqual(["1"]);

    expect((await connect()).status).toBe(200);
    await deliver();
    expect(await active()).toEqual(["erp"]);
    expect((await copy()).size).toBe(3);
    expect((await save()).status).toBe(200);
    await deliver();
    expect(await active()).toEqual(["susii"]);
    expect([...(await copy()).keys()]).toEqual(["1"]);
    expect((await getConnector(db, tenantId, `erp_${tenantId}`)).status).toBe("paused");
  });

  describe("going back to the SQL Server agent", () => {
    /** A business whose products came from an agent. */
    async function withAgent() {
      const business = await setup();
      const { client } = business;
      const created = await client.json<CreateConnectorResponse>(
        "/v1/admin/connectors",
        { method: "POST", json: { type: "sqlserver_agent", name: "Agente" } },
        201,
      );
      const { id } = created.connector;
      const push = (mode: "full" | "incremental", prices: Record<string, number>) => {
        const products = Object.entries(prices).map(([externalId, price]) => ({ externalId, name: externalId, price }));
        return deviceFetch(created.agentToken ?? "", `/v1/connectors/${id}/ingest`, {
          method: "POST",
          json: { mode, runId: crypto.randomUUID(), index: 0, final: true, totalBatches: 1, products },
        });
      };
      const send = async (...args: Parameters<typeof push>) => {
        expect((await push(...args)).status).toBe(202);
        await deliver();
      };
      const resume = (connector = id) => client.fetch(`/v1/admin/connectors/${connector}/resume`, { method: "POST" });
      const statuses = async () =>
        Object.fromEntries((await business.connectors()).connectors.map((c) => [c.provider ?? "agent", c.status]));
      const prices = async () => {
        const all = [...(await business.copy()).values()].filter(({ name }) => !name.startsWith("Mock"));
        return Object.fromEntries(all.map(({ externalId, price }) => [externalId, price]));
      };
      /** The sample catalog is not part of these tests. */
      await env.DB.prepare("DELETE FROM product WHERE tenant_id = ?").bind(business.tenantId).run();
      return { ...business, id, push, send, resume, statuses, prices };
    }

    it("returns to the products it had, at once and without waiting for the agent", async () => {
      const { client, tenantId, id, connected, connectors, push, send, resume, statuses, prices } = await withAgent();
      await send("full", { old: 100, wrench: 200, nail: 300 });
      // The agent itself removed one, before the ERP: it does not come back.
      await send("full", { wrench: 200, nail: 300 });
      await send("incremental", { nail: 350, screw: 50 });
      const before = (await connectors()).connectors.find((c) => c.id === id)?.lastSyncAt;
      await connected();
      expect(Object.keys(await prices()).sort()).toEqual([HAMMER, SAW, DRILL].sort());
      expect((await push("incremental", { nail: 1 })).status).toBe(409);

      const { products, cursor } = await pullProducts(db, tenantId, { cursor: 0, limit: 1000 });
      expect(products.length).toBeGreaterThan(0);
      const response = await resume();
      expect(response.status).toBe(200);
      expect(((await response.json()) as ResumeConnectorResponse).connector).toMatchObject({
        id,
        status: "active",
        lastRun: { status: "running" },
      });
      // Until the queue brings them back, registers keep selling what they had.
      expect(Object.keys(await prices())).toHaveLength(3);
      await deliver();
      expect(await prices()).toEqual({ wrench: 200, nail: 350, screw: 50 });
      expect(await statuses()).toEqual({ mock: "paused", erp: "paused", agent: "active" });

      const agent = (await connectors()).connectors.find((c) => c.id === id);
      expect(agent?.lastRun).toMatchObject({ status: "succeeded", received: 0, upserted: 3, deleted: 3 });
      // The date of the prices is still the one of the agent.
      expect(agent?.lastSyncAt).toBe(before);
      // A register that was up to date learns all of it, a page at a time.
      const seen = new Map<string, boolean>();
      for (let at = cursor, more = true; more; ) {
        const page = await pullProducts(db, tenantId, { cursor: at, limit: 2 });
        for (const item of page.products) seen.set(item.externalId, item.deleted);
        [at, more] = [page.cursor, page.hasMore];
      }
      expect(Object.fromEntries(seen)).toEqual({
        ...{ wrench: false, nail: false, screw: false },
        ...{ [HAMMER]: true, [SAW]: true, [DRILL]: true },
      });
      const { products: found } = await client.json<{ products: Array<{ externalId: string }> }>(
        "/v1/admin/products?q=wrench",
      );
      expect(found.map(({ externalId }) => externalId)).toEqual(["wrench"]);
    });

    it("then takes what the agent sends, and nothing of the ERP, until the owner chooses it again", async () => {
      const { connect, connected, told, cron, send, resume, statuses, prices } = await withAgent();
      await send("full", { wrench: 200, nail: 300 });
      await connected();
      // The ERP still had products in the queue.
      expect((await connect()).status).toBe(200);
      expect((await resume()).status).toBe(200);
      await deliver();
      expect(await prices()).toEqual({ wrench: 200, nail: 300 });
      await send("incremental", { nail: 310 });
      put(HAMMER, { salePrice: 1 });
      await told();
      expect(await cron(NOON.getTime())).toEqual([]);
      expect(await prices()).toEqual({ wrench: 200, nail: 310 });
      await send("full", { nail: 320 });
      expect(await prices()).toEqual({ nail: 320 });

      await connected();
      expect(await prices()).toEqual({ [HAMMER]: 1, [SAW]: 3990, [DRILL]: 0 });
      expect((await resume()).status).toBe(200);
      await deliver();
      // Not the one that the agent removed in between.
      expect(await prices()).toEqual({ nail: 320 });
      expect(await statuses()).toMatchObject({ erp: "paused", agent: "active" });
    });

    it("keeps the products of the ERP until the first full copy of an agent that never finished one", async () => {
      const { connected, send, resume, statuses, prices } = await withAgent();
      await send("incremental", { nail: 300 });
      await connected();
      expect((await resume()).status).toBe(200);
      await deliver();
      expect(Object.keys(await prices())).toHaveLength(3);
      expect(await statuses()).toMatchObject({ erp: "paused", agent: "active" });
      await send("full", { nail: 310, screw: 50 });
      expect(await prices()).toEqual({ nail: 310, screw: 50 });
    });

    it("sends again by itself what was lost or failed, until it is done", async () => {
      const { connected, connectors, id, send, resume, statuses, prices } = await withAgent();
      await send("full", { wrench: 200, nail: 300 });
      await connected();
      vi.spyOn(console, "error").mockImplementation(() => {});
      const run = async () => (await connectors()).connectors.find((c) => c.id === id)?.lastRun;
      const later = (minutes: number) => retryRestores(env, Date.now() + minutes * MINUTE);

      const queue = vi.spyOn(env.INGEST_QUEUE, "send").mockRejectedValue(new Error("Queue is down"));
      expect((await resume()).status).toBe(200);
      queue.mockRestore();
      expect(await statuses()).toMatchObject({ erp: "paused", agent: "active" });
      expect(Object.keys(await prices())).toHaveLength(3);
      // Not while it can still be on its way.
      expect(await later(5)).toBe(0);
      expect(await later(10)).toBe(1);

      // The products of the ERP cannot be removed.
      await env.DB.prepare(
        `CREATE TRIGGER fail_remove BEFORE UPDATE OF deleted_at ON product
         WHEN new.deleted_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'disk'); END`,
      ).run();
      await deliver();
      await env.DB.prepare("DROP TRIGGER fail_remove").run();
      expect(await run()).toMatchObject({ status: "failed" });
      expect(await later(20)).toBe(1);
      await deliver();
      expect(await prices()).toEqual({ wrench: 200, nail: 300 });
      expect(await run()).toMatchObject({ status: "succeeded", error: null, deleted: 3 });
      expect(await later(30)).toBe(0);
    });

    it("replaces Susii too, and finds by meaning all that came back", async () => {
      const { client, connected, send, resume, statuses, prices } = await withAgent();
      await send("full", Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`item${i}`, 100])));
      await connected();
      const row = { id: 1, code: "A", alias: null, name: "Plumilla", selling_price: "10.50", is_active: true };
      const fetching = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () =>
          Response.json({ skipped_count: false, page_size: 100, count: 1, results: [row] }),
        );
      const susii = { businessId: "1", token: "t", priceField: "selling_price", stockField: null, timeoutMs: 500 };
      expect((await client.fetch("/v1/admin/connectors/susii", { method: "PUT", json: susii })).status).toBe(200);
      await deliver();
      fetching.mockRestore();
      expect(await prices()).toEqual({ 1: 1050 });

      const { ai, calls } = createFakeAi();
      Object.assign(env, { AI: ai, VECTORIZE: createFakeVectorize().index });
      expect((await resume()).status).toBe(200);
      await deliver();
      Object.assign(env, { AI: undefined, VECTORIZE: undefined });
      expect(Object.keys(await prices())).toHaveLength(150);
      expect(await statuses()).toEqual({ mock: "paused", erp: "paused", susii: "paused", agent: "active" });
      expect(calls.reduce((sum, size) => sum + size, 0)).toBe(150);
    });

    it("does nothing late when the owner already went back to the ERP", async () => {
      const { connect, send, connected, resume, prices, statuses } = await withAgent();
      await send("full", { nail: 300 });
      await connected();
      expect((await resume()).status).toBe(200);
      expect((await connect()).status).toBe(200);
      await deliver();
      expect(Object.keys(await prices()).sort()).toEqual([HAMMER, SAW, DRILL].sort());
      expect(await statuses()).toMatchObject({ erp: "active", agent: "paused" });
    });

    it("refuses other connectors, and changes nothing for one that is in use", async () => {
      const [mine, other] = [await withAgent(), await withAgent()];
      await mine.send("full", { nail: 300 });
      expect((await mine.resume()).status).toBe(200);
      // Already in use.
      expect(sent).toEqual([]);
      await mine.connected();
      expect((await mine.resume(mine.onboarding.connectorId)).status).toBe(400);
      expect((await mine.resume(`erp_${mine.tenantId}`)).status).toBe(400);
      expect((await mine.resume(crypto.randomUUID())).status).toBe(404);
      expect((await other.resume(mine.id)).status).toBe(404);
      const anonymous = await exports.default.fetch(`https://app.test/api/v1/admin/connectors/${mine.id}/resume`, {
        method: "POST",
        headers: { origin: "http://localhost:3000" },
      });
      expect(anonymous.status).toBe(401);
      expect(await mine.statuses()).toMatchObject({ erp: "active", agent: "paused" });
    });
  });

  it("keeps the sale notes of the previous catalog as they were", async () => {
    const { client, tenantId, userId, onboarding, connected, copy } = await setup();
    const token = await activateDevice(client, onboarding.registerId);
    const [old] = (await copy()).values();
    if (!old) throw new Error("no product");
    const { results } = await env.DB.prepare("SELECT id FROM payment_method WHERE tenant_id = ? AND kind = 'cash'")
      .bind(tenantId)
      .all<{ id: string }>();
    const note: SaleNoteInput = {
      id: crypto.randomUUID(),
      storeId: onboarding.storeId,
      registerId: onboarding.registerId,
      series: "NV01",
      number: 1,
      sellerId: userId,
      items: [
        {
          id: crypto.randomUUID(),
          productId: old.id,
          description: old.name,
          quantity: 1,
          unitPrice: old.price,
          discount: 0,
        },
      ],
      payments: [{ id: crypto.randomUUID(), paymentMethodId: results[0]?.id ?? "", amount: old.price }],
      discount: 0,
      issuedAt: new Date().toISOString(),
    };
    expect(await pushSaleNotes(db, tenantId, [note])).toMatchObject({ accepted: [note.id] });
    const read = () => client.json(`/v1/admin/sale-notes/${note.id}`);
    const before = await read();
    await connected();
    expect(await read()).toEqual(before);
    // The register keeps selling without asking the ERP for anything.
    answer = "down";
    const next = { ...note, id: crypto.randomUUID(), number: 2 };
    next.items = note.items.map((item) => ({ ...item, id: crypto.randomUUID() }));
    next.payments = note.payments.map((payment) => ({ ...payment, id: crypto.randomUUID() }));
    expect(await pushSaleNotes(db, tenantId, [next])).toMatchObject({ accepted: [next.id] });
    const pull = await deviceFetch(token, "/v1/pos/catalog?cursor=0&limit=1000");
    expect(pull.status).toBe(200);
    expect(await pull.text()).toContain("Martillo");
  });
});

describe("changes of the ERP", () => {
  it("reach the registers with the next cron, and only the changes", async () => {
    const { connected, told, cron, copy, copiedAt, runs, erpConnector } = await setup();
    await connected();
    await copiedAt(NOON.getTime() - MINUTE);
    expect(await cron(NOON.getTime())).toEqual([]);

    const cursor = (await pullProducts(db, (await erpConnector()).tenantId, { cursor: 0, limit: 1000 })).cursor;
    put(SAW, { salePrice: 4200 });
    vi.spyOn(Date, "now").mockReturnValue(NOON.getTime());
    await told();
    vi.restoreAllMocks();
    expect(await cron(NOON.getTime())).toEqual(["3"]);
    expect((await copy()).get(SAW)?.price).toBe(4200);
    expect((await copy()).size).toBe(3);
    expect((await runs())[0]).toMatchObject({ mode: "incremental", status: "succeeded", received: 1, upserted: 1 });
    // A register downloads that product and nothing else.
    const { products } = await pullProducts(db, (await erpConnector()).tenantId, { cursor, limit: 1000 });
    expect(products.map(({ externalId }) => externalId)).toEqual([SAW]);
    // The sync counts as one: the screen shows its time.
    expect((await erpConnector()).lastSyncAt?.getTime()).toBeGreaterThan(Date.now() - MINUTE);
  });

  it("start again where the ERP says, when something was still open", async () => {
    const { connected, state } = await setup();
    resumeFrom = "1";
    await connected();
    expect((await state()).cursor).toBe("1");
  });

  it("are not lost when the notice arrives during a sync", async () => {
    const { connected, connect, told, state } = await setup();
    await connected();
    const changes = erp.changes.bind(erp);
    const spy = vi.spyOn(erp, "changes").mockImplementation(async (secret, request) => {
      const page = await changes(secret, request);
      await told();
      return page;
    });
    expect((await connect()).status).toBe(200);
    spy.mockRestore();
    const { startedAt, changedAt, cursor } = await state();
    expect(cursor).toBe("3");
    expect(changedAt).toBeGreaterThanOrEqual(startedAt ?? Number.POSITIVE_INFINITY);
  });

  it("wait for a full copy after a failure, and the registers keep theirs", async () => {
    const { connected, cron, copy, copiedAt, told, runs } = await setup();
    await connected();
    const before = await copy();
    await copiedAt(1);
    await told();
    answer = "down";
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await cron(NOON.getTime())).toEqual([null]);
    expect((await runs())[0]).toMatchObject({ status: "failed" });
    expect(await copy()).toEqual(before);
    answer = "ok";
    put(HAMMER, { name: "Martillo nuevo" });
    expect(await cron(NOON.getTime())).toEqual([null]);
    expect((await copy()).get(HAMMER)?.name).toBe("Martillo nuevo");
  });

  it("the full copy removes what the ERP does not have any more", async () => {
    const { connected, copy, copiedAt, cron } = await setup();
    await connected();
    catalog = catalog.filter((item) => item.id !== SAW);
    await copiedAt(1);
    await cron(NOON.getTime());
    expect([...(await copy()).keys()].sort()).toEqual([HAMMER, DRILL].sort());
  });

  it("a notice needs the secret", async () => {
    const { tenantId, connected, state } = await setup();
    await connected();
    const service = (exports as unknown as { ErpService: ErpService }).ErpService;
    let message = "";
    // `expect().rejects` leaves the rejection of the other Worker unhandled.
    try {
      await service.catalogChanged("wrong", tenantId);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe("Wrong ERP_SERVICE_SECRET");
    expect((await state()).changedAt).toBeUndefined();
  });

  it("a notice changes nothing in a business with another source", async () => {
    const { tenantId, onboarding, told } = await setup();
    const before = await getConnector(db, tenantId, onboarding.connectorId);
    await told();
    expect(await getConnector(db, tenantId, onboarding.connectorId)).toEqual(before);
  });
});

describe("when the cron asks the ERP", () => {
  const lima = (day: number, hour: number, minute = 0) => Date.UTC(2027, 0, day, hour + 5, minute);
  const ok = { status: "succeeded" } as const;
  const due = (erpState: object, now: number, last: { status: "succeeded" | "failed" | "running" } | undefined = ok) =>
    dueErpSync({ erp: erpState }, last, now);
  const copied = { cursor: "9", fullAt: lima(1, 23, 31), startedAt: lima(1, 23, 31) };

  it("only by day and only after a change", () => {
    expect(due(copied, lima(2, 12))).toBeNull();
    const changed = { ...copied, changedAt: lima(2, 3) };
    expect(due(changed, lima(2, 5, 59))).toBeNull();
    expect(due(changed, lima(2, 6))).toBe("incremental");
    expect(due(changed, lima(2, 22, 59))).toBe("incremental");
    expect(due(changed, lima(2, 23))).toBeNull();
    expect(due({ ...changed, startedAt: lima(2, 6) }, lima(2, 6, 10))).toBeNull();
  });

  it("copies everything once a night, at the time of the backup", () => {
    expect(due(copied, lima(2, 23, 29))).toBeNull();
    expect(due(copied, lima(2, 23, 30))).toBe("full");
    expect(due({ ...copied, fullAt: lima(2, 23, 30), startedAt: lima(2, 23, 30) }, lima(2, 23, 40))).toBeNull();
    // It is tried for an hour, and again when the store opens.
    expect(due(copied, lima(3, 0, 20), { status: "failed" })).toBe("full");
    expect(due(copied, lima(3, 0, 30), { status: "failed" })).toBeNull();
    expect(due(copied, lima(3, 6))).toBe("full");
  });

  it("copies everything when it cannot be sure", () => {
    expect(due({}, lima(2, 12))).toBe("full");
    expect(due(copied, lima(2, 12), { status: "failed" })).toBe("full");
    // One that never finished: `hasRunningSync` stops waiting for it.
    expect(due(copied, lima(2, 12), { status: "running" })).toBe("full");
    expect(dueErpSync({}, undefined, lima(2, 12))).toBe("full");
  });
});

describe("opening a product at a register", () => {
  /** Two stores with a register each, linked to a branch; a third branch has no store. */
  async function twoStores() {
    const owner = await setup();
    const { client, onboarding } = owner;
    await owner.connected();
    const { store } = await client.json<{ store: { id: string } }>(
      "/v1/admin/stores",
      { method: "POST", json: { name: "Norte" } },
      201,
    );
    const { register } = await client.json<RegisterResponse>(
      "/v1/admin/registers",
      { method: "POST", json: { storeId: store.id, name: "Caja Norte", series: "NV02" } },
      201,
    );
    const branch = (branchName: string, storeId: string | null, quantity: number) => ({
      branchId: crypto.randomUUID(),
      branchName,
      storeId,
      quantity,
    });
    const stock = [
      branch("Principal", onboarding.storeId, 5.5),
      branch("Norte", store.id, 0),
      branch("Almacén", null, 12),
    ];
    put(HAMMER, { stock });
    const idOf = async (externalId: string) => (await owner.copy()).get(externalId)?.id ?? "";
    const open = async (token: string, ...productIds: string[]) => {
      const response = await deviceFetch(token, "/v1/pos/live-products", { method: "POST", json: { productIds } });
      expect(response.status).toBe(200);
      return (await response.json()) as PosLiveSearchResponse;
    };
    return {
      ...owner,
      storeId: store.id,
      stock,
      idOf,
      open,
      main: await activateDevice(client, onboarding.registerId),
      north: await activateDevice(client, register.id),
    };
  }

  it("shows the stock of its own branch, and the others apart", async () => {
    const { tenantId, idOf, open, main, north } = await twoStores();
    const id = await idOf(HAMMER);
    const here = await open(main, id);
    expect(here).toMatchObject({ available: true, products: [{ id, price: 2500, stock: 5.5 }] });
    expect(here.products[0]?.otherBranches).toEqual([
      { name: "Norte", stock: 0 },
      { name: "Almacén", stock: 12 },
    ]);
    const there = await open(north, id);
    expect(there.products[0]).toMatchObject({ stock: 0 });
    expect(there.products[0]?.otherBranches).toEqual([
      { name: "Principal", stock: 5.5 },
      { name: "Almacén", stock: 12 },
    ]);
    expect(JSON.stringify([here, there])).not.toMatch(/0[.]777|cost/i);
    expect(looked[0]).toEqual({ tenantId, productIds: [HAMMER] });
  });

  it("says that the own stock is not known while the store has no branch", async () => {
    const { stock, storeId, idOf, open, north } = await twoStores();
    put(HAMMER, { stock: stock.filter((branch) => branch.storeId !== storeId) });
    const { products } = await open(north, await idOf(HAMMER));
    expect(products[0]).toMatchObject({ stock: null, otherBranches: [{ name: "Principal" }, { name: "Almacén" }] });
  });

  it("gives the price of now, and leaves the copy to the sync that the ERP already asked for", async () => {
    const { idOf, open, main, copy, runs } = await twoStores();
    const id = await idOf(HAMMER);
    const before = await runs();
    put(HAMMER, { salePrice: 2790 });
    expect((await open(main, id)).products).toMatchObject([{ price: 2790 }]);
    // Another run would hide that a sync failed, and the full copy that repairs it.
    expect(sent).toEqual([]);
    expect(await runs()).toEqual(before);
    expect((await copy()).get(HAMMER)?.price).toBe(2500);
    // No longer for sale, or without a price: the source answered.
    put(HAMMER, { active: false });
    expect(await open(main, id)).toEqual({ available: true, products: [] });
    put(HAMMER, { salePrice: 0 });
    expect(await open(main, id)).toEqual({ available: true, products: [], skipped: 1 });
  });

  it("does not say that there is none when the ERP does not know", async () => {
    const { idOf, open, main } = await twoStores();
    const { products } = await open(main, await idOf(SAW));
    expect(products[0]).toMatchObject({ stock: null });
    expect(products[0]).not.toHaveProperty("otherBranches");
  });

  it("keeps selling with the copy when the ERP fails, is slow or answers something else", async () => {
    const { idOf, open, main } = await twoStores();
    const id = await idOf(HAMMER);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const kind of ["down", "slow", "other"] as const) {
      answer = kind;
      const start = Date.now();
      expect([kind, await open(main, id)]).toEqual([kind, { available: false, products: [] }]);
      expect(Date.now() - start).toBeLessThan(2500);
    }
    answer = "ok";
    Object.assign(env, { ERP_CATALOG: undefined });
    expect((await open(main, id)).available).toBe(false);
    expect((await deviceFetch(main, "/v1/pos/catalog?cursor=0&limit=1000")).status).toBe(200);
  });

  it("is never searched by text, and says so to the register", async () => {
    const { main } = await twoStores();
    const bootstrap = (await (await deviceFetch(main, "/v1/pos/bootstrap")).json()) as PosBootstrapResponse;
    expect(bootstrap.liveSearch).toMatchObject({
      source: "el ERP",
      timeoutMs: 1500,
      searchable: false,
      copySyncedAt: null,
    });
    const search = await deviceFetch(main, "/v1/pos/live-search?q=martillo");
    expect(await search.json()).toEqual({ available: false, products: [] });
    expect(looked).toEqual([]);
  });

  it("answers nothing about the products of another business, nor without a device", async () => {
    const [mine, other] = [await twoStores(), await twoStores()];
    expect(await mine.open(mine.main, await other.idOf(SAW))).toEqual({ available: false, products: [] });
    expect(looked).toEqual([]);
    const anonymous = await exports.default.fetch("https://app.test/api/v1/pos/live-products", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ productIds: ["x"] }),
    });
    expect(anonymous.status).toBe(401);
  });

  it("shows another business only the total, never the branches", async () => {
    const [mine, partner] = [await twoStores(), await twoStores()];
    put(HAMMER, { stock: partner.stock });
    const { code } = await mine.client.json<{ code: string }>(
      "/v1/admin/catalog-shares/invites",
      { method: "POST" },
      201,
    );
    await partner.client.json("/v1/admin/catalog-shares/accept", { method: "POST", json: { code } });
    const found = await findElsewhere(env, db, mine.tenantId, await mine.idOf(HAMMER), () => {});
    expect(found).toMatchObject([{ name: "Martillo", stock: 17.5, match: "same" }]);
    expect(JSON.stringify(found)).not.toMatch(/Almacén|otherBranches/);
    // What a branch owes does not hide what another one has.
    put(HAMMER, { stock: partner.stock.map((branch, index) => ({ ...branch, quantity: index === 0 ? 5 : -5 })) });
    expect(await findElsewhere(env, db, mine.tenantId, await mine.idOf(HAMMER), () => {})).toMatchObject([
      { stock: 5 },
    ]);
  });
});
