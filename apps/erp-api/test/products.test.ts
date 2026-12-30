import { schema } from "@ticketya/erp-db";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { inTransaction } from "../src/lib/transaction";
import { units } from "../src/services/product-catalogs";
import {
  createProduct,
  deleteProduct,
  getProduct,
  holdProducts,
  listProducts,
  recordLastCosts,
  updateProduct,
} from "../src/services/products";
import { createTenant, useDb, writeAs } from "./helpers";

const { auditLog, product } = schema;
const db = useDb();

// Any table with a foreign key counts; the real ones come with later tasks.
beforeAll(async () => {
  await db.execute(sql`create table test_movement (tenant_id text not null, product_id uuid,
    foreign key (tenant_id, product_id) references product (tenant_id, id) on delete restrict)`);
});

async function setUp() {
  const { tenantId } = await createTenant(db);
  const unit = await writeAs(db, tenantId, (w) => units.create(w, { name: "Unidad", sunatCode: "NIU" }));
  const add = (name: string) => writeAs(db, tenantId, (w) => createProduct(w, ["owner"], { name, unitId: unit.id }));
  const move = (id: string) => sql`insert into test_movement values (${tenantId}, ${id})`;
  return { tenantId, unit, add, move };
}

describe("a product with movements", () => {
  it("is deactivated, never deleted, and keeps its unit", async () => {
    const { tenantId, add, move } = await setUp();
    const { id } = await add("A");
    await db.execute(move(id));
    const box = await writeAs(db, tenantId, (w) => units.create(w, { name: "Caja", sunatCode: "BX" }));
    await expect(writeAs(db, tenantId, (w) => deleteProduct(w, id))).rejects.toMatchObject({
      status: 409,
      message: "No puedes eliminar el producto porque ya tiene movimientos. Desactívalo.",
    });
    const update = (data: object) => writeAs(db, tenantId, (w) => updateProduct(w, ["owner"], id, data));
    await expect(update({ unitId: box.id })).rejects.toMatchObject({ status: 409 });
    expect(await update({ name: "B", active: false })).toMatchObject({ name: "B", active: false });
  });

  it("is not deleted while its first movement is being saved", async () => {
    const { tenantId, add, move } = await setUp();
    const { id } = await add("A");
    let deletion: Promise<unknown> | undefined;
    await inTransaction(db, async (tx) => {
      await holdProducts(tx, tenantId, [id]);
      deletion = writeAs(db, tenantId, (w) => deleteProduct(w, id)).catch((error) => error);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await tx.execute(move(id));
    });
    expect(await deletion).toMatchObject({ status: 409 });
  });
});

describe("holdProducts", () => {
  it("gives the products with their unit, and refuses what cannot be sold", async () => {
    const { tenantId, add } = await setUp();
    const [a, b, gone] = [await add("A"), await add("B"), await add("C")];
    await writeAs(db, tenantId, (w) => updateProduct(w, ["owner"], b.id, { active: false }));
    await writeAs(db, tenantId, (w) => deleteProduct(w, gone.id));
    const hold = (ids: string[], options = {}, tenant = tenantId) =>
      inTransaction(db, (tx) => holdProducts(tx, tenant, ids, options));
    expect((await hold([a.id, a.id])).get(a.id)).toMatchObject({ name: "A", unit: { sunatCode: "NIU" } });
    expect(await hold([])).toEqual(new Map());
    await expect(hold([a.id, b.id])).rejects.toMatchObject({
      status: 409,
      message: 'El producto "B" está desactivado.',
    });
    await expect(hold([a.id, gone.id])).rejects.toMatchObject({ status: 404 });
    await expect(hold([a.id], {}, (await setUp()).tenantId)).rejects.toMatchObject({ status: 404 });
    expect((await hold([a.id, b.id, gone.id], { includeInactive: true })).size).toBe(3);
  });

  it("waits for a change of unit and gives the new one", async () => {
    const { tenantId, add } = await setUp();
    const { id } = await add("A");
    const box = await writeAs(db, tenantId, (w) => units.create(w, { name: "Caja", sunatCode: "BX" }));
    let holding: ReturnType<typeof holdProducts> | undefined;
    await writeAs(db, tenantId, async (w) => {
      await updateProduct(w, ["owner"], id, { unitId: box.id });
      holding = inTransaction(db, (tx) => holdProducts(tx, tenantId, [id]));
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect((await holding)?.get(id)?.unit).toMatchObject({ sunatCode: "BX" });
  });

  it("does not make sales of the same product wait for each other", async () => {
    const { tenantId, add } = await setUp();
    const { id } = await add("A");
    await inTransaction(db, async (tx) => {
      await holdProducts(tx, tenantId, [id]);
      expect((await inTransaction(db, (other) => holdProducts(other, tenantId, [id]))).size).toBe(1);
    });
  });
});

describe("the last cost", () => {
  it("is written by purchases, audited, and hidden from who may not see it", async () => {
    const { tenantId, add } = await setUp();
    const { id } = await add("A");
    await writeAs(db, tenantId, async (w) => {
      await holdProducts(w.tx, tenantId, [id], { lock: "no key update" });
      await recordLastCosts(w, new Map([[id, { pen: "12.34567891", usd: "3.3" }]]));
    });
    const cost = { lastCostPen: "12.3456789", lastCostUsd: "3.3000000" };
    for (const role of ["owner", "accountant"] as const) {
      expect(await getProduct(db, tenantId, [role], id)).toMatchObject(cost);
    }
    const query = { page: 1, pageSize: 10, includeInactive: "false" } as const;
    for (const role of ["sales", "warehouse"] as const) {
      const one = await getProduct(db, tenantId, [role], id);
      const { products } = await listProducts(db, tenantId, [role], query);
      const saved = await writeAs(db, tenantId, (w) => updateProduct(w, [role], id, { name: "B" }));
      expect(JSON.stringify([one, products, saved])).not.toMatch(/cost|12\.34|3\.30/i);
    }
    // Changing the product keeps the cost.
    expect(await getProduct(db, tenantId, ["owner"], id)).toMatchObject({ name: "B", ...cost });
    const entries = await db.select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(entries.filter(({ after }) => (after as { lastCostPen: string }).lastCostPen)).toHaveLength(3);
  });

  it("two purchases at the same time do not block each other for good", async () => {
    const { tenantId, add } = await setUp();
    const [a, b] = [await add("A"), await add("B")];
    const buy = (ids: string[], pen: string) =>
      writeAs(db, tenantId, async (w) => {
        await holdProducts(w.tx, tenantId, ids, { lock: "no key update" });
        await recordLastCosts(w, new Map(ids.map((id) => [id, { pen, usd: null }])));
      });
    await Promise.all(Array.from({ length: 10 }, (_, n) => buy(n % 2 ? [a.id, b.id] : [b.id, a.id], `${n + 1}`)));
    const [first, second] = await db.select().from(product).where(eq(product.tenantId, tenantId));
    expect(first?.lastCostPen).toBe(second?.lastCostPen);
  });
});

it("search stays fast with 12,500 products", async () => {
  const { tenantId, unit } = await setUp();
  await db.execute(sql`insert into brand (id, tenant_id, name)
    select gen_random_uuid(), ${tenantId}, 'Marca ' || n from generate_series(1, 200) n`);
  await db.execute(sql`insert into product (id, tenant_id, code, sku, name, unit_id, brand_id, search_text)
    select gen_random_uuid(), ${tenantId}, n, 'ROD-' || n, 'Rodamiento rígido de bolas serie ' || n, ${unit.id},
      (select id from brand where tenant_id = ${tenantId} and name = 'Marca ' || (n % 200 + 1)),
      lpad(n::text, 6, '0') || ' rod ' || n || ' rod' || n || ' rodamiento rigido de bolas serie ' || n
    from generate_series(1, 12500) n`);
  await db.execute(sql`analyze product`);
  const search = { page: 1, pageSize: 50, includeInactive: "false" } as const;
  const queries = [{}, { q: "rodamiento" }, { q: "ROD-12499" }, { q: "bolas marca 77" }, { q: "nada" }, { page: 250 }];
  for (const query of queries) {
    const start = performance.now();
    await listProducts(db, tenantId, ["sales"], { ...search, ...query });
    const ms = performance.now() - start;
    // Far above what it takes (tens of milliseconds), so a busy machine does not fail it.
    expect(ms, JSON.stringify(query)).toBeLessThan(1000);
  }
});
