import { env } from "cloudflare:workers";
import { createDb } from "@ticketya/db";
import { describe, expect, it } from "vitest";
import { pullProducts, upsertProducts } from "../src/services/catalog";
import { seedTenant } from "./seed";

const db = createDb(env.DB);

describe("upsertProducts + pullProducts", () => {
  it("assigns increasing versions and updates existing products in place", async () => {
    const { tenantId, connectorId } = await seedTenant();
    await upsertProducts(db, tenantId, connectorId, "run_1", [
      { externalId: "1", name: "Grifo cromado", price: 4590, active: true },
      { externalId: "2", name: "Tubo PVC 1/2", price: 1050, active: true },
    ]);
    await upsertProducts(db, tenantId, connectorId, "run_2", [
      { externalId: "1", name: "Grifo cromado", price: 4990, active: true },
    ]);

    const page = await pullProducts(db, tenantId, { cursor: 0, limit: 10 });
    expect(page.products.map((p) => [p.externalId, p.price, p.version])).toEqual([
      ["2", 1050, 2],
      ["1", 4990, 3],
    ]);
    expect(page.cursor).toBe(3);
    expect(page.hasMore).toBe(false);
  });

  it("paginates with the version cursor", async () => {
    const { tenantId, connectorId } = await seedTenant();
    await upsertProducts(
      db,
      tenantId,
      connectorId,
      "run_1",
      ["a", "b", "c"].map((externalId) => ({ externalId, name: `Producto ${externalId}`, price: 100, active: true })),
    );
    const first = await pullProducts(db, tenantId, { cursor: 0, limit: 2 });
    const second = await pullProducts(db, tenantId, { cursor: first.cursor, limit: 2 });
    expect(first.hasMore).toBe(true);
    expect([...first.products, ...second.products].map((p) => p.externalId)).toEqual(["a", "b", "c"]);
    expect(second.hasMore).toBe(false);
  });

  it("indexes products for full-text search", async () => {
    const { tenantId, connectorId } = await seedTenant();
    await upsertProducts(db, tenantId, connectorId, "run_1", [
      { externalId: "1", name: "Llave térmica 2x20A", price: 3500, active: true },
    ]);
    const { results } = await env.DB.prepare(
      "SELECT p.external_id FROM product_fts f JOIN product p ON p.rowid = f.rowid WHERE product_fts MATCH ? AND p.tenant_id = ?",
    )
      .bind("termi*", tenantId)
      .all();
    expect(results).toEqual([{ external_id: "1" }]);
  });
});
