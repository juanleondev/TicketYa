import { randomUUID } from "node:crypto";
import { schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { type APIRequestContext, createTwoBranches, expect } from "./helpers";

export const PATH = "/api/v1/purchases";
export const NOW = new Date().toISOString();
export const UNKNOWN = "01900000-0000-7000-8000-00000000ffff";
const { payableMovement, stockBalance, stockMovement } = schema;
type NewClient = Parameters<typeof createTwoBranches>[0];
export type Data = Record<string, unknown>;

/** Stock and the movements of a debt have no endpoint yet: they are read from the database. */
const db = drizzle(new Pool({ connectionString: process.env.ERP_E2E_DATABASE_URL, allowExitOnIdle: true }));

export const daysAgo = (days: number) => toLimaDateString(Date.now() - days * 86_400_000);

export const send = (client: APIRequestContext, data: Data, key: string = randomUUID()) =>
  client.post(PATH, { data, headers: { "Idempotency-Key": key } });

export async function post(client: APIRequestContext, path: string, data: Data) {
  const response = await client.post(`/api/v1/${path}`, { data, headers: { "Idempotency-Key": randomUUID() } });
  expect(response.status(), await response.text()).toBe(201);
  return Object.values(await response.json())[0] as { id: string; name: string; unit: { id: string } } & Data;
}

export async function setUp(newClient: NewClient) {
  const tenant = await createTwoBranches(newClient);
  const { owner, main, north, tenantId } = tenant;
  const { units } = await (await owner.get("/api/v1/units")).json();
  const { warehouses } = await (await owner.get("/api/v1/warehouses")).json();
  const warehouseOf = (branch: { id: string }): string =>
    warehouses.find((row: { branchId: string }) => row.branchId === branch.id).id;
  const [here, there] = [warehouseOf(main), warehouseOf(north)];
  const add = (path: string, data: Data) => post(owner, path, data);
  const addSupplier = (docNumber: string, name: string) =>
    post(owner, "parties", { docType: "ruc", docNumber, name, isSupplier: true });
  const supplier = await addSupplier("20999999027", "Importadora Prueba S.A.");
  const addProduct = (name: string, data: Data = {}) => post(owner, "products", { name, unitId: units[0].id, ...data });
  const [nail, pipe] = [await addProduct("Clavo"), await addProduct("Tubo")];
  let number = 0;
  /** A valid purchase of 10 nails at 2.00, with another number each time. */
  const purchase = (change: Data = {}): Data => ({
    draft: false,
    warehouseId: here,
    supplierId: supplier.id,
    series: "F001",
    number: String(++number),
    issueDate: daysAgo(0),
    lines: [{ productId: nail.id, quantity: "10", unitCost: "2" }],
    ...change,
  });
  const buy = async (change: Data = {}, client = owner) => {
    const response = await send(client, purchase(change));
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).purchase;
  };
  const cancel = (id: string, client = owner) =>
    client.post(`${PATH}/${id}/void`, { data: { reason: "Mal digitada" } });
  const stockOf = async (productId: string, warehouseId = here) => {
    const [row] = await db
      .select()
      .from(stockBalance)
      .where(and(eq(stockBalance.productId, productId), eq(stockBalance.warehouseId, warehouseId)));
    return row?.quantity ?? null;
  };
  const costOf = async (id: string) => {
    const { product } = await (await owner.get(`/api/v1/products/${id}`)).json();
    return [product.lastCostPen, product.lastCostUsd];
  };
  const movements = () =>
    db.select().from(stockMovement).where(eq(stockMovement.tenantId, tenantId)).orderBy(asc(stockMovement.sequence));
  const debts = () =>
    db
      .select()
      .from(payableMovement)
      .where(eq(payableMovement.tenantId, tenantId))
      .orderBy(asc(payableMovement.createdAt), asc(payableMovement.id));
  const total = async () => (await (await owner.get(PATH)).json()).total;
  return {
    ...tenant,
    ...{ unit2: units[1].id, here, there, supplier, add, addSupplier, addProduct, nail, pipe, purchase, buy, cancel },
    ...{ stockOf, costOf, movements, debts, total },
  };
}

export const audited = async (owner: APIRequestContext, id: string, entity = "purchase") =>
  (await (await owner.get(`/api/v1/audit-log?entity=${entity}&entityId=${id}`)).json()).entries.map(
    (entry: { action: string }) => entry.action,
  );
