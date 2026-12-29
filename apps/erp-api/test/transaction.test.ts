import { randomUUID } from "node:crypto";
import { schema } from "@ticketya/erp-db";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { recordAudit } from "../src/lib/audit";
import { inTransaction, lockRow, lockRows } from "../src/lib/transaction";
import { createTenant, useDb } from "./helpers";

const { auditLog, company } = schema;
const db = useDb();

/** Uses the RUC as a counter: the only column of the base tables that can count. */
const START = 10_000_000_000;

async function counter() {
  const tenant = await createTenant(db);
  await db
    .update(company)
    .set({ ruc: String(START) })
    .where(eq(company.id, tenant.company.id));
  const read = async () => Number((await db.select().from(company).where(eq(company.id, tenant.company.id)))[0]?.ruc);
  return { ...tenant, id: tenant.company.id, read };
}

describe("inTransaction and lockRow", () => {
  it("concurrent transactions on the same row lose no update", async () => {
    const { tenantId, id, read } = await counter();
    await Promise.all(
      Array.from({ length: 20 }, () =>
        inTransaction(db, async (tx) => {
          const row = await lockRow(tx, company, tenantId, id);
          await tx.execute(sql`select pg_sleep(0.01)`);
          await tx
            .update(company)
            .set({ ruc: String(Number(row.ruc) + 1) })
            .where(eq(company.id, id));
        }),
      ),
    );
    expect(await read()).toBe(START + 20);
  });

  it("a failure in the middle leaves nothing written", async () => {
    const { tenantId, id, read } = await counter();
    const failing = inTransaction(db, async (tx) => {
      await tx.update(company).set({ ruc: "20111111111" }).where(eq(company.id, id));
      await recordAudit(tx, { tenantId, userId: null }, { action: "company.updated", entity: "company", entityId: id });
      throw new Error("halfway");
    });
    await expect(failing).rejects.toThrow("halfway");
    expect(await read()).toBe(START);
    expect(await db.$count(auditLog, eq(auditLog.tenantId, tenantId))).toBe(0);
  });

  it("starts again after a deadlock", async () => {
    const a = await counter();
    const b = await counter();
    let runs = 0;
    const lockBoth = (first: typeof a, second: typeof a) =>
      inTransaction(db, async (tx) => {
        runs++;
        for (const { tenantId, id } of [first, second]) {
          const row = await lockRow(tx, company, tenantId, id);
          await tx
            .update(company)
            .set({ ruc: String(Number(row.ruc) + 1) })
            .where(eq(company.id, id));
          await tx.execute(sql`select pg_sleep(0.2)`);
        }
      });
    await Promise.all([lockBoth(a, b), lockBoth(b, a)]);
    expect(runs).toBeGreaterThan(2);
    expect([await a.read(), await b.read()]).toEqual([START + 2, START + 2]);
  });

  it("lets others insert rows that reference a locked one", async () => {
    const { tenantId, id } = await counter();
    await inTransaction(db, async (tx) => {
      await lockRow(tx, company, tenantId, id);
      await inTransaction(db, (other) =>
        recordAudit(other, { tenantId, userId: null }, { action: "x.y", entity: "x", entityId: "1" }),
      );
    });
  });

  it("does not find missing, deleted or other tenants' rows", async () => {
    const { tenantId, id } = await counter();
    const other = await counter();
    const find = (tenant: string, ids: string[]) => inTransaction(db, (tx) => lockRows(tx, company, tenant, ids));
    expect(await find(tenantId, [id, id])).toHaveLength(1);
    expect(await find(tenantId, [])).toEqual([]);
    await expect(find(other.tenantId, [id])).rejects.toMatchObject({ status: 404 });
    await expect(find(tenantId, [id, randomUUID()])).rejects.toMatchObject({ status: 404 });
    await db.update(company).set({ deletedAt: new Date(), deletedBy: "u" }).where(eq(company.id, id));
    await expect(find(tenantId, [id])).rejects.toMatchObject({ status: 404 });
  });
});

describe("audit log", () => {
  let tenantId: string;
  beforeAll(async () => {
    ({ tenantId } = await createTenant(db));
    await recordAudit(db as never, { tenantId, userId: "u" }, { action: "x.y", entity: "x", entityId: "1" });
  });

  it("cannot be changed or deleted from the API", async () => {
    const mine = eq(auditLog.tenantId, tenantId);
    const rejected = { cause: { code: "23001" } };
    await expect(db.update(auditLog).set({ action: "z" }).where(mine)).rejects.toMatchObject(rejected);
    await expect(db.delete(auditLog).where(mine)).rejects.toMatchObject(rejected);
  });
});
