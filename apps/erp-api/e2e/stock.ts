import { randomUUID } from "node:crypto";
import { createDb, schema } from "@ticketya/erp-db";
import { sum, toQuantity } from "@ticketya/erp-db/decimal";
import { and, asc, eq } from "drizzle-orm";
import { Pool } from "pg";
import { systemBranches } from "../src/lib/branch-access";
import { inTransaction } from "../src/lib/transaction";
import { moveStock } from "../src/services/stock";
import { type APIRequestContext, createTwoBranches, expect } from "./helpers";

const { stockBalance, stockMovement, stockTransfer, stockTransferLine } = schema;
// Never closed: a worker shares it between files, and it does not keep the process alive.
const pool = new Pool({ connectionString: process.env.ERP_E2E_DATABASE_URL, max: 2, allowExitOnIdle: true });
const db = createDb(pool);

/** Two branches with a warehouse each and two products, with stock in the first one. */
export async function createStock(newClient: Parameters<typeof createTwoBranches>[0]) {
  const tenant = await createTwoBranches(newClient);
  const { tenantId, owner, main, north } = tenant;
  const { warehouses } = await (await owner.get("/api/v1/warehouses")).json();
  const warehouseOf = (branch: { id: string }): { id: string; name: string } =>
    warehouses.find((row: { branchId: string }) => row.branchId === branch.id);
  const [from, to] = [warehouseOf(main), warehouseOf(north)];
  const { units } = await (await owner.get("/api/v1/units")).json();
  const unit = units.find((row: { sunatCode: string }) => row.sunatCode === "NIU");
  const add = async (name: string, more: object = {}) => {
    const headers = { "Idempotency-Key": randomUUID() };
    const response = await owner.post("/api/v1/products", { data: { name, unitId: unit.id, ...more }, headers });
    expect(response.status()).toBe(201);
    return (await response.json()).product as { id: string; code: string; name: string };
  };
  const [nail, pipe] = [await add("Clavo"), await add("Tubo")];

  /** What came in with a purchase. There is no endpoint for it yet, so it uses the service of all of them. */
  const buy = (productId: string, quantity: string, warehouseId = from.id, unitCost: string | null = "2.5") =>
    inTransaction(db, async (tx) => {
      const w = { tx, tenantId, userId: "e2e", branches: systemBranches() };
      const source = { type: "purchase", id: randomUUID() } as const;
      await moveStock(w, source, [{ line: "1", productId, warehouseId, reason: "purchase", quantity, unitCost }]);
    });
  /** What a register sold, maybe before the ERP knew. */
  const sell = (productId: string, quantity: string, occurredAt = new Date()) =>
    inTransaction(db, (tx) =>
      moveStock(
        { tx, tenantId, userId: "e2e", branches: systemBranches() },
        { type: "sale_note", id: randomUUID(), occurredAt },
        [{ line: "1", productId, warehouseId: from.id, reason: "sale", quantity }],
        { alreadyHappened: true },
      ),
    );
  await buy(nail.id, "100");
  await buy(pipe.id, "10.5");

  const balance = async (productId: string, warehouseId: string) => {
    const [row] = await db
      .select()
      .from(stockBalance)
      .where(
        and(
          eq(stockBalance.tenantId, tenantId),
          eq(stockBalance.productId, productId),
          eq(stockBalance.warehouseId, warehouseId),
        ),
      );
    return row?.quantity ?? "0.0000";
  };
  const movements = (productId: string, warehouseId: string) =>
    db
      .select()
      .from(stockMovement)
      .where(
        and(
          eq(stockMovement.tenantId, tenantId),
          eq(stockMovement.productId, productId),
          eq(stockMovement.warehouseId, warehouseId),
        ),
      )
      .orderBy(asc(stockMovement.sequence));
  /** All the warehouses and what is on the road. */
  const total = async (productId: string) => {
    const balances = await db
      .select({ quantity: stockBalance.quantity })
      .from(stockBalance)
      .where(and(eq(stockBalance.tenantId, tenantId), eq(stockBalance.productId, productId)));
    const onTheRoad = await db
      .select({ quantity: stockTransferLine.quantity })
      .from(stockTransferLine)
      .innerJoin(stockTransfer, eq(stockTransfer.id, stockTransferLine.transferId))
      .where(
        and(
          eq(stockTransfer.tenantId, tenantId),
          eq(stockTransferLine.productId, productId),
          eq(stockTransfer.status, "sent"),
        ),
      );
    return toQuantity(sum([...balances, ...onTheRoad].map((row) => row.quantity)));
  };
  return { ...tenant, from, to, nail, pipe, add, buy, sell, balance, movements, total };
}

/** POST with a key of its own. */
export const post = (client: APIRequestContext, path: string, data: object, key: string = randomUUID()) =>
  client.post(`/api/v1/${path}`, { data, headers: { "Idempotency-Key": key } });
