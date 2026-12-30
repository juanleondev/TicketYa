import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { createDb, type Database, newId, schema } from "@ticketya/erp-db";
import { databaseUrl } from "@ticketya/erp-db/environments";
import { toLimaDateString } from "@ticketya/shared";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import { systemBranches } from "../../src/lib/branch-access";
import { DEV_SESSION_HEADER, type Session } from "../../src/lib/session";
import { inTransaction } from "../../src/lib/transaction";
import { SUNAT_UNITS } from "../../src/schemas/product-catalogs";
import { searchTextOf } from "../../src/services/products";
import { moveStock, type StockLine } from "../../src/services/stock";
import { BRANDS, randomFrom, type SampleProduct, sampleProducts } from "./catalog";

/**
 * `pnpm sample-data`, with `pnpm dev` running: an invented business with two branches, each with its store,
 * register, series and warehouse, about 12,500 products and stock movements that happened over three months (all recorded today). A new
 * business each time, because nothing can be deleted. Only for this machine: the database must be local and the
 * addresses are fixed.
 */
const { values: options } = parseArgs({
  options: {
    products: { type: "string", default: "12500" },
    sales: { type: "string", default: "60000" },
  },
});
const [productCount, saleCount] = [Number(options.products), Number(options.sales)];
if (!Number.isInteger(productCount) || !Number.isInteger(saleCount) || productCount < 100 || saleCount < 0) {
  throw new Error("--products (100 or more) and --sales must be whole numbers.");
}

const TICKETYA = "http://127.0.0.1:8787";
const ERP = "http://127.0.0.1:8788";
const PASSWORD = "muestra-local-1";
const PIN = "2580";
const DAYS = 90;
const DAY = 86_400_000;

type Json = Record<string, never> & { [key: string]: unknown };

/** Requests to one of the APIs, as one person. Any answer that is not the expected one stops the script. */
function client(base: string, headers: Record<string, string>) {
  let cookie = "";
  const send = (method: string, path: string, body?: object) =>
    fetch(base + path, {
      method,
      headers: { ...headers, "Idempotency-Key": randomUUID(), "Content-Type": "application/json", cookie },
      body: body && JSON.stringify(body),
    }).catch((cause) => {
      throw new Error(`Nothing answers at ${base}: run \`pnpm dev\` first.`, { cause });
    });
  // biome-ignore lint/suspicious/noExplicitAny: each answer is read once, right here.
  const call = async (method: string, path: string, body?: object): Promise<any> => {
    const response = await send(method, path, body);
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) cookie = cookies.map((value) => value.split(";")[0]).join("; ");
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response.json();
  };
  return { call, send };
}

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  const start = Date.now();
  const result = await run();
  console.log(`${name}: ${((Date.now() - start) / 1000).toFixed(1)} s`);
  return result;
}

/** TicketYa has no endpoint to enable the ERP, on purpose: it is done in its database. */
async function enableErp(tenantId: string) {
  const url = `${TICKETYA}/cdn-cgi/local/explorer/api/d1/database/00000000-0000-0000-0000-000000000000/raw`;
  const sql = `UPDATE tenant_settings SET erp_enabled_at = unixepoch() * 1000 WHERE tenant_id = '${tenantId}'`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sql }),
  });
  if (!response.ok) throw new Error(`The ERP could not be enabled: ${await response.text()}`);
}

/** A business in TicketYa with two stores, a register in each one and a seller. */
async function createBusiness(email: string) {
  const { call, send } = client(TICKETYA, { Origin: "http://localhost:3000" });
  const name = "Ferretería de Muestra";
  await call("POST", "/api/auth/sign-up/email", { name: "Rosa Peña", email, password: PASSWORD });
  const { id: tenantId } = await call("POST", "/api/auth/organization/create", { name, slug: randomUUID() });
  await call("POST", "/api/v1/admin/onboarding", { businessName: name });
  const { stores } = await call("GET", "/api/v1/admin/stores");
  const { store: north } = await call("POST", "/api/v1/admin/stores", { name: "Tienda Norte" });
  await call("POST", "/api/v1/admin/registers", { storeId: north.id, name: "Caja Norte", series: "NV02" });
  await call("POST", "/api/v1/admin/sellers", { name: "Luis Soto", pin: PIN });
  await enableErp(tenantId);
  /** 409: a copy is already running. */
  const useErpCatalog = async () => {
    for (let attempt = 0; attempt < 60; attempt++) {
      const response = await send("PUT", "/api/v1/admin/connectors/erp");
      if (response.ok) break;
      if (response.status !== 409) throw new Error(`The ERP's catalog: ${response.status} ${await response.text()}`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    for (let attempt = 0; attempt < 300; attempt++) {
      const { connectors } = await call("GET", "/api/v1/admin/connectors");
      const run = connectors.find((row: Json) => row.provider === "erp")?.lastRun;
      if (run?.status === "succeeded") return;
      if (run?.status === "failed") throw new Error(`TicketYa could not copy the catalog of the ERP: ${run.error}`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error("TicketYa did not finish copying the catalog of the ERP.");
  };
  return { tenantId: tenantId as string, stores: [stores[0].id, north.id] as [string, string], useErpCatalog };
}

/** The company and its two branches, through the API, so they get their series, warehouses, IGV rate and units. */
async function createCompany(tenantId: string, [main, north]: [string, string]) {
  const session: Session = { tenantId, user: { id: "sample", name: "Rosa Peña" }, roles: ["owner"], branches: "all" };
  const { call } = client(ERP, { [DEV_SESSION_HEADER]: encodeURIComponent(JSON.stringify(session)) });
  await call("POST", "/api/v1/company", { ruc: "20999999991", legalName: "Ferretería de Muestra S.A.C." });
  const { branches } = await call("GET", "/api/v1/branches");
  await call("PATCH", `/api/v1/branches/${branches[0].id}`, { storeId: main });
  await call("POST", "/api/v1/branches", { name: "Sucursal Norte", establishmentCode: "0001", storeId: north });
  for (const [docNumber, name, isSupplier] of [
    ["20999999019", "Constructora de Muestra S.A.C.", false],
    ["20999999027", "Importadora de Muestra S.A.", true],
  ] as const) {
    await call("POST", "/api/v1/parties", { docType: "ruc", docNumber, name, isSupplier, isCustomer: !isSupplier });
  }
  const { warehouses } = await call("GET", "/api/v1/warehouses");
  const { units } = await call("GET", "/api/v1/units");
  return { warehouseIds: warehouses.map((row: Json) => row.id) as string[], units: units as Json[] };
}

function* chunks<T>(rows: readonly T[], size: number): Generator<T[]> {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

/** Straight to the database: one by one through the API they would take minutes. */
async function addProducts(db: Database, tenantId: string, existingUnits: Json[], samples: SampleProduct[]) {
  const { brand, product, productFamily, productGroup, unit } = schema;
  const unitIds = new Map(existingUnits.map((row) => [String(row.sunatCode), String(row.id)]));
  const brandIds = new Map(BRANDS.map((name) => [name, newId()]));
  const familyIds = new Map(samples.map(({ family }) => [family, newId()]));
  const groupIds = new Map(samples.map(({ family, group }) => [group, { id: newId(), family }]));
  const idOf = (ids: ReadonlyMap<string, string>, name: string) => {
    const id = ids.get(name);
    if (!id) throw new Error(`${name} is missing`);
    return id;
  };
  const rows = samples.map(({ family, group, brand: brandName, unit: unitCode, ...sample }, index) => ({
    id: newId(),
    tenantId,
    code: index + 1,
    familyId: idOf(familyIds, family),
    groupId: groupIds.get(group)?.id ?? null,
    brandId: idOf(brandIds, brandName),
    unitCode,
    ...sample,
  }));
  await db.transaction(async (tx) => {
    const missing = [...new Set(rows.map((row) => row.unitCode))].filter((code) => !unitIds.has(code));
    for (const code of missing) {
      const id = newId();
      await tx.insert(unit).values({ id, tenantId, name: SUNAT_UNITS[code], sunatCode: code });
      unitIds.set(code, id);
    }
    await tx.insert(brand).values([...brandIds].map(([name, id]) => ({ id, tenantId, name })));
    await tx.insert(productFamily).values([...familyIds].map(([name, id]) => ({ id, tenantId, name })));
    await tx
      .insert(productGroup)
      .values(
        [...groupIds].map(([name, { id, family }]) => ({ id, tenantId, name, familyId: idOf(familyIds, family) })),
      );
    for (const part of chunks(rows, 1000)) {
      await tx.insert(product).values(
        part.map(({ unitCode, ...row }) => ({
          ...row,
          unitId: idOf(unitIds, unitCode),
          searchText: searchTextOf(row),
        })),
      );
    }
  });
  return rows.filter((row) => row.active && row.unitCode !== "ZZ");
}

/** What was counted on the first day, and what the registers sold since then. A few products end below zero. */
async function addStock(
  db: Database,
  tenantId: string,
  products: Awaited<ReturnType<typeof addProducts>>,
  warehouseIds: string[],
) {
  const random = randomFrom(2);
  const start = Date.now() - DAYS * DAY;
  const move = (source: { type: "stock_count" | "sale_note"; occurredAt: Date }, lines: Omit<StockLine, "line">[]) =>
    inTransaction(db, (tx) =>
      moveStock(
        { tx, tenantId, userId: "sample", branches: systemBranches() },
        { ...source, id: randomUUID() },
        lines.map((line, index) => ({ ...line, line: String(index + 1) })),
      ),
    );
  const places = warehouseIds.map((warehouseId, index) => ({
    warehouseId,
    // The second branch keeps fewer products, some of them only there.
    kept: products.filter(() => random() < (index === 0 ? 0.9 : 0.5)),
    sold: new Map<string, number>(),
  }));
  // Few products sell a lot. 100 lines at a time: what matters is the order of the days, not the tickets.
  const sales = Array.from({ length: Math.ceil(saleCount / 100) }, (_, batch) => {
    const place = places[batch % places.length] as (typeof places)[number];
    const lines = Array.from({ length: Math.min(100, saleCount - batch * 100) }, () => {
      const { id } = place.kept[Math.floor(random() ** 3 * place.kept.length)] as { id: string };
      const quantity = 1 + Math.floor(random() * 3);
      place.sold.set(id, (place.sold.get(id) ?? 0) + quantity);
      return { productId: id, warehouseId: place.warehouseId, reason: "sale" as const, quantity: String(quantity) };
    });
    return lines;
  });
  for (const { warehouseId, kept, sold } of places) {
    for (const part of chunks(kept, 1000)) {
      const lines = part.map(({ id, listPrice }) => {
        const wanted = sold.get(id) ?? 0;
        const left = random() < 0.02 ? -Math.ceil(random() * 5) : Math.floor(random() * 60);
        return {
          productId: id,
          warehouseId,
          reason: "count" as const,
          quantity: String(Math.max(1, wanted + left)),
          unitCost: listPrice ? (Number(listPrice) * 0.6).toFixed(4) : null,
        };
      });
      await move({ type: "stock_count", occurredAt: new Date(start) }, lines);
    }
  }
  for (const [batch, lines] of sales.entries()) {
    await move({ type: "sale_note", occurredAt: new Date(start + (batch / sales.length) * DAYS * DAY) }, lines);
  }
}

// Before creating anything: it refuses more products than there are.
const samples = sampleProducts(productCount);
const pool = new Pool({ connectionString: databaseUrl("local") });
try {
  const db = createDb(pool);
  const email = `muestra-${toLimaDateString(new Date())}-${randomUUID().slice(0, 6)}@example.com`;
  const business = await step("Business in TicketYa", () => createBusiness(email));
  const { tenantId, stores, useErpCatalog } = business;
  const { warehouseIds, units } = await step("Company in the ERP", () => createCompany(tenantId, stores));
  if (!(await db.$count(schema.company, eq(schema.company.tenantId, tenantId)))) {
    throw new Error("The ERP API uses another database: see apps/erp-api/.env and ERP_DATABASE_URL.");
  }
  const products = await step(`${productCount} products`, () => addProducts(db, tenantId, units, samples));
  await step(`Stock and ${saleCount} sold lines`, () => addStock(db, tenantId, products, warehouseIds));
  await pool.query("analyze");
  await step("Catalog copied to TicketYa", useErpCatalog);
  console.log(`\nSign in at http://localhost:3000 and http://localhost:3001 with ${email} / ${PASSWORD}`);
  console.log(`Seller's PIN: ${PIN}. Tenant: ${tenantId}`);
} finally {
  await pool.end();
}
