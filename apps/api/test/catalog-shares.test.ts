import { env } from "cloudflare:workers";
import { createDb, schema } from "@ticketya/db";
import type {
  CatalogSharesResponse,
  PosBootstrapResponse,
  PosElsewhereResponse,
  ShareInviteResponse,
  ShareLookupResponse,
} from "@ticketya/shared";
import { newId } from "@ticketya/shared";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { upsertProducts } from "../src/services/catalog";
import { findElsewhere } from "../src/services/elsewhere";
import { embedPendingProducts } from "../src/services/semantic";
import { createFakeAi, createFakeQueue, createFakeVectorize } from "./fakes";
import { activateDevice, createOnboardedOwner, deviceFetch } from "./helpers";

const db = createDb(env.DB);
type Owner = Awaited<ReturnType<typeof createOnboardedOwner>>;
type Item = { externalId: string; name: string; price: number; sku?: string; alias?: string; barcode?: string };

async function ownerWith(businessName: string, items: Item[]) {
  const owner = await createOnboardedOwner();
  await owner.client.json("/v1/admin/settings", { method: "PATCH", json: { businessName } });
  // Its own connector: the trial catalog's full sync may still be running and would delete these.
  const connectorId = newId();
  await db
    .insert(schema.connector)
    .values({ id: connectorId, tenantId: owner.tenantId, name: "Test", type: "sqlserver_agent" });
  await upsertProducts(
    db,
    owner.tenantId,
    connectorId,
    "run_1",
    items.map((item) => ({ ...item, active: true })),
  );
  return owner;
}

const SHARES = "/v1/admin/catalog-shares";
const invite = (owner: Owner) => owner.client.json<ShareInviteResponse>(`${SHARES}/invites`, { method: "POST" }, 201);
const accept = (owner: Owner, code: string) =>
  owner.client.fetch(`${SHARES}/accept`, { method: "POST", json: { code } });
async function link(a: Owner, b: Owner) {
  const { code } = await invite(a);
  expect((await accept(b, code)).status).toBe(200);
}

const { queue } = createFakeQueue();
async function elsewhere(owner: Owner, externalId: string, bindings: object = {}) {
  const item = await db.query.product.findFirst({
    where: and(eq(schema.product.tenantId, owner.tenantId), eq(schema.product.externalId, externalId)),
  });
  const products = await findElsewhere(
    { ...env, INGEST_QUEUE: queue, ...bindings },
    db,
    owner.tenantId,
    item?.id ?? "",
    () => {},
  );
  return { id: item?.id ?? "", products };
}

describe("agreements", () => {
  it("needs both owners: a code from one, accepted once by the other", async () => {
    const [a, b, c] = await Promise.all([ownerWith("Rodafe", []), ownerWith("Lions", []), ownerWith("Third", [])]);
    const first = await invite(a);
    const { code } = await invite(a);
    // A new code replaces the previous one.
    expect((await accept(b, first.code)).status).toBe(404);
    expect((await accept(a, code)).status).toBe(400);
    const typed = `${code.slice(0, 5)}-${code.slice(5)}`.toLowerCase();
    expect(
      await b.client.json<ShareLookupResponse>(`${SHARES}/lookup`, { method: "POST", json: { code: typed } }),
    ).toEqual({ businessName: "Rodafe" });
    expect((await b.client.json<CatalogSharesResponse>(SHARES)).shares).toEqual([]);
    expect((await accept(b, typed)).status).toBe(200);
    expect((await accept(c, code)).status).toBe(404);

    const [mine] = (await a.client.json<CatalogSharesResponse>(SHARES)).shares;
    expect(mine).toMatchObject({ businessName: "Lions" });
    expect((await b.client.json<CatalogSharesResponse>(SHARES)).shares).toMatchObject([{ businessName: "Rodafe" }]);
    // Already linked, in either direction.
    expect((await accept(a, (await invite(b)).code)).status).toBe(409);
    // A third business cannot end it.
    expect((await c.client.fetch(`${SHARES}/${mine?.id}`, { method: "DELETE" })).status).toBe(404);
  });

  it("rejects an expired code and administrators who are not the owner", async () => {
    const [a, b] = await Promise.all([ownerWith("A", []), ownerWith("B", [])]);
    const { code } = await invite(a);
    await db
      .update(schema.catalogShare)
      .set({ inviteExpiresAt: new Date(Date.now() - 1) })
      .where(eq(schema.catalogShare.tenantId, a.tenantId));
    expect((await accept(b, code)).status).toBe(404);
    await db.update(schema.member).set({ role: "admin" }).where(eq(schema.member.organizationId, a.tenantId));
    expect((await a.client.fetch(`${SHARES}/invites`, { method: "POST" })).status).toBe(403);
  });
});

describe("products elsewhere", () => {
  const wiper = {
    externalId: "1",
    name: 'Plumilla limpiaparabrisas 20"',
    price: 2800,
    alias: "PR-2041",
    sku: "ROD-020",
  };
  const theirs = [
    { externalId: "x1", name: "Plumilla 20 Bosch", price: 3100, sku: "PR-2041" },
    { externalId: "x2", name: 'Plumilla limpiaparabrisas 18"', price: 2500, sku: "L-18" },
    { externalId: "x3", name: "Filtro de aceite", price: 1500, sku: "ROD-020" },
  ];

  it("shows nothing without an agreement, and nothing again once it ends", async () => {
    const [a, b] = await Promise.all([ownerWith("Rodafe", [wiper]), ownerWith("Lions", theirs)]);
    expect((await elsewhere(a, "1")).products).toEqual([]);
    // A code nobody accepted opens nothing.
    await invite(a);
    expect((await elsewhere(a, "1")).products).toEqual([]);

    await link(a, b);
    const { products, id } = await elsewhere(a, "1");
    // Same code with a word in common; same code on an unrelated product does not count.
    expect(products).toEqual([
      expect.objectContaining({ businessName: "Lions", name: "Plumilla 20 Bosch", price: 3100, match: "same" }),
      expect.objectContaining({ name: 'Plumilla limpiaparabrisas 18"', stock: null, match: "similar" }),
    ]);
    expect(Object.keys(products[0] ?? {}).sort()).toEqual(
      ["brand", "businessName", "match", "name", "price", "priceUsd", "stock", "unit"].sort(),
    );
    // It works both ways.
    expect((await elsewhere(b, "x1")).products).toMatchObject([{ businessName: "Rodafe", match: "same" }]);

    // Through the register's API.
    const token = await activateDevice(a.client, a.onboarding.registerId);
    const get = async <T>(path: string) => (await (await deviceFetch(token, path)).json()) as T;
    expect((await get<PosBootstrapResponse>("/v1/pos/bootstrap")).sharedCatalogs).toBe(true);
    expect((await get<PosElsewhereResponse>(`/v1/pos/products/${id}/elsewhere`)).products).toHaveLength(2);
    const { id: foreign } = await elsewhere(b, "x1");
    expect((await deviceFetch(token, `/v1/pos/products/${foreign}/elsewhere`)).status).toBe(404);

    const [share] = (await b.client.json<CatalogSharesResponse>(SHARES)).shares;
    await b.client.json(`${SHARES}/${share?.id}`, { method: "DELETE" });
    expect((await elsewhere(a, "1")).products).toEqual([]);
    expect((await get<PosBootstrapResponse>("/v1/pos/bootstrap")).sharedCatalogs).toBe(false);
  });

  it("finds products that mean the same with Workers AI", async () => {
    // Words that the trial catalog does not have: it may load at any moment, and would match too.
    const [a, b] = await Promise.all([
      ownerWith("A", [{ externalId: "1", name: "Velvet sofa", price: 100 }]),
      ownerWith("B", [
        { externalId: "2", name: "Velvet couch", price: 200 },
        { externalId: "3", name: "Claw hammer", price: 300 },
      ]),
    ]);
    await link(a, b);
    const bindings = { AI: createFakeAi().ai, VECTORIZE: createFakeVectorize().index };
    await embedPendingProducts(bindings, db, b.tenantId);
    expect((await elsewhere(a, "1", bindings)).products).toMatchObject([
      { name: "Velvet couch", price: 200, match: "similar" },
    ]);
  });
});
