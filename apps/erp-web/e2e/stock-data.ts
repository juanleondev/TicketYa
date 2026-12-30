import { randomUUID } from "node:crypto";
import { systemBranches } from "../../erp-api/src/lib/branch-access";
import { openDb } from "../../erp-api/src/lib/db";
import { inTransaction } from "../../erp-api/src/lib/transaction";
import { moveStock, type StockLine, type StockSource } from "../../erp-api/src/services/stock";
import { COMPANY, type Tenant } from "./helpers";

type Branch = { id: string; name: string };

/** A company with two branches, two products and nothing in its warehouses. */
export async function openShop(tenant: Tenant) {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  // The company comes with its first branch.
  const { branches } = await tenant.read<{ branches: Branch[] }>("/api/v1/branches");
  await tenant.write("PATCH", `/api/v1/branches/${branches[0]?.id}`, { name: "Centro" });
  const data = { name: "Norte", establishmentCode: "0001" };
  branches.push((await tenant.write<{ branch: Branch }>("POST", "/api/v1/branches", data)).branch);
  const { warehouses } = await tenant.read<{ warehouses: { id: string; branchId: string }[] }>("/api/v1/warehouses");
  const [center, north] = branches.map(({ id }) => ({
    id,
    warehouseId: warehouses.find(({ branchId }) => branchId === id)?.id ?? "",
  })) as [{ id: string; warehouseId: string }, { id: string; warehouseId: string }];
  const { units } = await tenant.read<{ units: { id: string }[] }>("/api/v1/units");
  const add = async (name: string, more: object = {}) => {
    const data = { name, unitId: units[0]?.id, ...more };
    return (await tenant.write<{ product: { id: string } }>("POST", "/api/v1/products", data)).product.id;
  };
  return { center, north, add, move: (...args: MoveArguments) => move(tenant.id, ...args) };
}

type MoveArguments = [
  productId: string,
  warehouseId: string,
  reason: StockLine["reason"],
  quantity: string,
  source?: StockSource,
];

/** Purchases have no endpoint yet, so stock comes in through the service, on the database of the API. */
async function move(tenantId: string, ...[productId, warehouseId, reason, quantity, source]: MoveArguments) {
  const connectionString = process.env.ERP_E2E_DATABASE_URL ?? "";
  const { db, close } = openDb({ ERP_DB: { connectionString } } as Parameters<typeof openDb>[0]);
  try {
    await inTransaction(db, (tx) =>
      moveStock(
        { tx, tenantId, userId: "ana", branches: systemBranches() },
        source ?? { type: "adjustment", id: randomUUID() },
        [{ line: "1", productId, warehouseId, reason, quantity }],
      ),
    );
  } finally {
    await close();
  }
}
