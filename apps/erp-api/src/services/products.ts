import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { decimal, toUnitPrice } from "@ticketya/erp-db/decimal";
import { normalizeText, tokenize } from "@ticketya/search";
import { and, asc, desc, eq, getTableColumns, gt, inArray, isNull, max, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { conflicts, fail } from "../lib/errors";
import { isReferenced } from "../lib/references";
import type { Role } from "../lib/session";
import { lockRow, lockRows } from "../lib/transaction";
import type { Write } from "../lib/write";
import {
  type ChangePricesRequest,
  type ChangePricesResponse,
  COST_ROLES,
  type CreateProductRequest,
  type Product,
  type ProductListQuery,
  type ProductsResponse,
  type UpdateProductRequest,
} from "../schemas/products";
import { brands, families, groups, units } from "./product-catalogs";
import { inDraft, wasPurchased } from "./purchase-drafts";

const { brand, company, party, product, productFamily, productGroup, purchase, purchaseLine, unit } = schema;
export type ProductRow = typeof product.$inferSelect;
type Reader = Pick<Database, "select" | "selectDistinctOn">;

export const PRODUCT_NOT_FOUND = "Producto no encontrado.";

/** Whether something registered uses it. A draft of a purchase does not count. */
const wasUsed = async (tx: Transaction, tenantId: string, id: string) =>
  (await isReferenced(tx, product, tenantId, id, { except: [purchaseLine] })) ||
  wasPurchased(tx, tenantId, eq(purchaseLine.productId, id));

const onConflict = conflicts({
  product_sku_idx: "Ya tienes un producto activo con ese código comercial.",
  product_barcode_idx: "Ya tienes un producto activo con ese código de barras.",
});

/** How people see the internal code. */
export const paddedCode = (code: number) => String(code).padStart(6, "0");

/** For the audit log, short: people search in it and export it to Excel, and a document can have 500 lines. */
export const describeLine = ({ code, quantity }: { code: number; quantity: string }) =>
  `${paddedCode(code)}: ${decimal(quantity).toFixed()}`;

/** A code without separators or accents. Not `normalizeText`, which rewrites fractions and units. */
const joinCode = (code: string) =>
  code
    .normalize("NFD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/** The description as it is written: `normalizeText` turns "10 metros" into "10m", and "metros" was typed too. */
const plainText = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

type SearchableProduct = Pick<ProductRow, "code" | "sku" | "previousCode" | "barcode" | "name">;

/** Codes are also indexed without separators, so "TUB1/2" and "TUB12" find "TUB-1/2". */
export function searchTextOf({ code, sku, previousCode, barcode, name }: SearchableProduct): string {
  const codes = [sku, previousCode, barcode].filter((value) => value !== null);
  const texts = [paddedCode(code), ...codes.map(normalizeText), ...codes.map(joinCode), normalizeText(name)];
  return [...new Set([...texts, plainText(name)])].join(" ");
}

/** Products with the names of what they point to, also when that was deleted later. */
const selectProducts = (db: Reader) =>
  db
    .select({
      row: product,
      family: { id: productFamily.id, name: productFamily.name },
      group: { id: productGroup.id, name: productGroup.name },
      brand: { id: brand.id, name: brand.name },
      unit: { id: unit.id, name: unit.name, sunatCode: unit.sunatCode },
      supplier: { id: party.id, name: party.name },
    })
    .from(product)
    .innerJoin(unit, and(eq(unit.tenantId, product.tenantId), eq(unit.id, product.unitId)))
    .leftJoin(productFamily, and(eq(productFamily.tenantId, product.tenantId), eq(productFamily.id, product.familyId)))
    .leftJoin(productGroup, and(eq(productGroup.tenantId, product.tenantId), eq(productGroup.id, product.groupId)))
    .leftJoin(brand, and(eq(brand.tenantId, product.tenantId), eq(brand.id, product.brandId)))
    .leftJoin(party, and(eq(party.tenantId, product.tenantId), eq(party.id, product.supplierId)));
type Joined = Awaited<ReturnType<typeof selectProducts>>[number];

/** What a line costs on top of its net cost, in percent. */
export const igvRateOf = (igvType: string | null, igvRate: string | null) =>
  igvType === "taxed" ? (igvRate ?? "0") : "0";

/**
 * The last cost of a product is the one of its latest purchase that is not void: the last issue date, and
 * then the last one registered. So neither an old document typed late nor a void leaves a wrong cost. What
 * came for free does not count.
 */
export async function latestCosts(db: Reader, tenantId: string, productIds: readonly string[]) {
  if (productIds.length === 0) return new Map<string, never>();
  const rows = await db
    .selectDistinctOn([purchaseLine.productId], {
      productId: purchaseLine.productId,
      pen: purchaseLine.netCostPen,
      usd: purchaseLine.netCostUsd,
      igvType: purchaseLine.igvType,
      igvRate: purchase.igvRate,
    })
    .from(purchaseLine)
    .innerJoin(purchase, and(eq(purchase.tenantId, purchaseLine.tenantId), eq(purchase.id, purchaseLine.purchaseId)))
    .where(
      and(
        eq(purchaseLine.tenantId, tenantId),
        inArray(purchaseLine.productId, [...productIds]),
        isNull(purchaseLine.deletedAt),
        eq(purchase.status, "registered"),
        gt(purchaseLine.netCostPen, "0"),
      ),
    )
    .orderBy(
      purchaseLine.productId,
      desc(purchase.issueDate),
      desc(purchase.registeredAt),
      desc(purchase.id),
      desc(purchaseLine.position),
    );
  return new Map(
    rows.map(({ productId, pen, usd, igvType, igvRate }) => [
      productId,
      { pen, usd, igvRate: igvRateOf(igvType, igvRate) },
    ]),
  );
}

async function toProducts(db: Reader, tenantId: string, rows: Joined[], roles: readonly Role[]): Promise<Product[]> {
  const seesCost = roles.some((role) => COST_ROLES.includes(role));
  const bought = seesCost ? rows.flatMap(({ row }) => (row.lastCostPen ? [row.id] : [])) : [];
  const costs = await latestCosts(db, tenantId, bought);
  return rows.map((one) => toProduct(one, seesCost, costs.get(one.row.id)?.igvRate ?? null));
}

function toProduct({ row, ...names }: Joined, seesCost: boolean, lastCostIgvRate: string | null): Product {
  const { id, sku, previousCode, barcode, name, igvType, listPrice, minPrice, sunatCode, active } = row;
  return {
    id,
    code: paddedCode(row.code),
    sku,
    previousCode,
    barcode,
    name,
    ...names,
    igvType,
    listPrice,
    minPrice,
    sunatCode,
    active,
    ...(seesCost && { lastCostPen: row.lastCostPen, lastCostUsd: row.lastCostUsd, lastCostIgvRate }),
    deletedAt: row.deletedAt?.toISOString() ?? null,
  };
}

/** Every word must be in the description, in a code or in the name of the brand. */
async function matches(db: Reader, tenantId: string, q: string): Promise<SQL | undefined> {
  const words = [...new Set(tokenize(q))];
  // Only symbols, which can be a whole code. Never everything: a change of prices starts from what is found.
  if (words.length === 0) return hasCode(q);
  // Few rows, and this way renaming a brand does not rewrite its products.
  const all = await db.select({ id: brand.id, name: brand.name }).from(brand).where(eq(brand.tenantId, tenantId));
  const named = all.map(({ id, name }) => ({ id, name: normalizeText(name) }));
  const everyWord = words.map((word) => {
    const ids = named.filter(({ name }) => name.includes(word)).map(({ id }) => id);
    // `strpos`, not `like`: nothing to escape.
    const inText = sql`strpos(${product.searchText}, ${word}) > 0`;
    return ids.length > 0 ? (or(inText, inArray(product.brandId, ids)) as SQL) : inText;
  });
  // A code typed with other separators than the stored one: "6205.2RS" for "6205-2RS".
  const joined = joinCode(q);
  return or(and(...everyWord), joined.length > 2 ? sql`strpos(${product.searchText}, ${joined}) > 0` : undefined);
}

/** 0 when a code is exactly what was typed or scanned, 1 when it is the internal one, and 2 for the others. */
function byExactCode(q: string): SQL {
  const text = q.toLowerCase();
  const internal = /^\d{1,9}$/.test(q) ? sql`when ${product.code} = ${Number(q)} then 1` : sql``;
  return sql`case when ${text} in (lower(${product.sku}), lower(${product.barcode}), lower(${product.previousCode}))
    then 0 ${internal} else 2 end`;
}
export const hasCode = (code: string): SQL => sql`${byExactCode(code)} < 2`;

type ProductFilter = Pick<ProductListQuery, "q" | "familyId" | "groupId" | "brandId" | "supplierId">;

/** Condition and order of any list of products. It leaves out neither the inactive nor the deleted ones. */
export async function searchProducts(
  db: Reader,
  tenantId: string,
  { q, familyId, groupId, brandId, supplierId }: ProductFilter,
) {
  const where = and(
    eq(product.tenantId, tenantId),
    familyId ? eq(product.familyId, familyId) : undefined,
    groupId ? eq(product.groupId, groupId) : undefined,
    brandId ? eq(product.brandId, brandId) : undefined,
    supplierId ? eq(product.supplierId, supplierId) : undefined,
    q ? await matches(db, tenantId, q) : undefined,
  );
  const orderBy = [...(q ? [byExactCode(q)] : []), sql`${product.name} collate "es-x-icu"`, asc(product.id)];
  return { where, orderBy };
}

export async function listProducts(
  db: Database,
  tenantId: string,
  roles: readonly Role[],
  { includeInactive, page, pageSize, ...filter }: ProductListQuery,
): Promise<ProductsResponse> {
  const search = await searchProducts(db, tenantId, filter);
  const where = and(
    search.where,
    isNull(product.deletedAt),
    includeInactive === "true" ? undefined : eq(product.active, true),
  );
  const [total, rows] = await Promise.all([
    db.$count(product, where),
    selectProducts(db)
      .where(where)
      .orderBy(...search.orderBy)
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { page, pageSize, total, products: await toProducts(db, tenantId, rows, roles) };
}

/** Also finds deleted ones: documents keep pointing to them. */
export async function getProduct(db: Reader, tenantId: string, roles: readonly Role[], id: string): Promise<Product> {
  const rows = await selectProducts(db).where(and(eq(product.tenantId, tenantId), eq(product.id, id)));
  const [found] = await toProducts(db, tenantId, rows, roles);
  return found ?? fail(404, PRODUCT_NOT_FOUND);
}

/** Reads what a product points to so that nobody deletes it meanwhile; products do not wait for each other. */
async function hold<T extends PgTable & { id: PgColumn; tenantId: PgColumn; deletedAt: PgColumn }>(
  tx: Transaction,
  table: T,
  tenantId: string,
  id: string,
  notFound: string,
): Promise<T["$inferSelect"]> {
  const [row] = await tx
    .select()
    .from(table as PgTable)
    .where(and(eq(table.tenantId, tenantId), eq(table.id, id), isNull(table.deletedAt)))
    .for("share");
  return (row as T["$inferSelect"] | undefined) ?? fail(404, notFound);
}

/** The same for whom something is bought from. */
export async function holdSupplier(tx: Transaction, tenantId: string, id: string): Promise<void> {
  const supplier = await hold(tx, party, tenantId, id, "Proveedor no encontrado.");
  if (!supplier.isSupplier) fail(400, `"${supplier.name}" no está registrado como proveedor.`);
}

type References = Pick<ProductRow, "familyId" | "groupId" | "brandId" | "unitId" | "supplierId">;

/** Checks the references that change. What was there before stays valid. */
async function holdReferences({ tx, tenantId }: Write, next: References, before?: References) {
  const changed = (key: keyof References) => (next[key] !== before?.[key] ? next[key] : null);
  const [familyId, brandId, unitId, supplierId] = [
    changed("familyId"),
    changed("brandId"),
    changed("unitId"),
    changed("supplierId"),
  ];
  if (familyId) await hold(tx, productFamily, tenantId, familyId, families.notFound);
  if (next.groupId && (changed("groupId") || next.familyId !== before?.familyId)) {
    const group = await hold(tx, productGroup, tenantId, next.groupId, groups.notFound);
    if (group.familyId !== next.familyId) fail(400, "El grupo no es de la familia elegida.");
  }
  if (brandId) await hold(tx, brand, tenantId, brandId, brands.notFound);
  if (unitId) await hold(tx, unit, tenantId, unitId, units.notFound);
  if (supplierId) {
    await holdSupplier(tx, tenantId, supplierId);
  }
}

/** A group on its own brings its family. */
async function familyOf(
  { tx, tenantId }: Write,
  { familyId, groupId }: { familyId?: string | null; groupId?: string | null },
) {
  if (familyId !== undefined || !groupId) return familyId;
  return (await hold(tx, productGroup, tenantId, groupId, groups.notFound)).familyId;
}

function checkPrices({ listPrice, minPrice }: Prices) {
  if (listPrice && minPrice && decimal(minPrice).gt(decimal(listPrice))) {
    fail(400, "El precio mínimo no puede ser mayor que el precio de lista.");
  }
}

/** Under a lock on the company, so two products never get the same. Deleted ones count: it is not reused. */
async function nextCode({ tx, tenantId }: Write): Promise<number> {
  const [owner] = await tx.select().from(company).where(eq(company.tenantId, tenantId)).for("no key update");
  if (!owner) fail(409, "Primero registra los datos de tu empresa.");
  const [last] = await tx
    .select({ code: max(product.code) })
    .from(product)
    .where(eq(product.tenantId, tenantId));
  return (last?.code ?? 0) + 1;
}

export async function createProduct(w: Write, roles: readonly Role[], input: CreateProductRequest): Promise<Product> {
  const { tx, tenantId, audit } = w;
  const values = {
    ...input,
    familyId: (await familyOf(w, input)) ?? null,
    groupId: input.groupId ?? null,
    brandId: input.brandId ?? null,
    supplierId: input.supplierId ?? null,
    listPrice: input.listPrice ?? null,
    minPrice: input.minPrice ?? null,
    sku: input.sku ?? null,
    previousCode: input.previousCode ?? null,
    barcode: input.barcode ?? null,
  };
  checkPrices(values);
  await holdReferences(w, values);
  const code = await nextCode(w);
  const [row] = await tx
    .insert(product)
    .values({ ...values, tenantId, code, searchText: searchTextOf({ ...values, code }) })
    .returning()
    .catch(onConflict);
  if (!row) throw new Error("The product was not inserted");
  await audit({ action: "product.created", entity: "product", entityId: row.id, after: row });
  return getProduct(tx, tenantId, roles, row.id);
}

export async function updateProduct(
  w: Write,
  roles: readonly Role[],
  id: string,
  input: UpdateProductRequest,
): Promise<Product> {
  const { tx, tenantId, audit } = w;
  const before = await lockRow(tx, product, tenantId, id, PRODUCT_NOT_FOUND);
  const familyId = await familyOf(w, input);
  const changes = Object.fromEntries(
    Object.entries({ ...input, familyId }).filter(([, value]) => value !== undefined),
  ) as Partial<ProductRow>;
  const next: ProductRow = { ...before, ...changes };
  checkPrices(next);
  if (next.unitId !== before.unitId && (await wasUsed(tx, tenantId, id))) {
    fail(409, "No puedes cambiar la unidad porque el producto ya tiene movimientos. Registra uno nuevo.");
  }
  await holdReferences(w, next, before);
  const [after] = await tx
    .update(product)
    .set({ ...changes, searchText: searchTextOf(next) })
    .where(and(eq(product.tenantId, tenantId), eq(product.id, id)))
    .returning()
    .catch(onConflict);
  if (!after) throw new Error("The product was not updated");
  await audit({ action: "product.updated", entity: "product", entityId: id, before, after });
  return getProduct(tx, tenantId, roles, id);
}

type Prices = Pick<ProductRow, "listPrice" | "minPrice">;
const samePrice = (a: string | null, b: string | null) => (a && b ? decimal(a).eq(decimal(b)) : a === b);
const samePrices = (a: Prices, b: Prices) => samePrice(a.listPrice, b.listPrice) && samePrice(a.minPrice, b.minPrice);

/** Many at once, all or none. One statement, however many they are. */
export async function changePrices(
  { tx, tenantId, audit }: Write,
  { products }: ChangePricesRequest,
): Promise<ChangePricesResponse> {
  const wanted = new Map(products.map((change) => [change.id, change]));
  const rows = await lockRows(
    tx,
    product,
    tenantId,
    [...wanted.keys()],
    "Uno de los productos ya no existe. Vuelve a ver los precios antes de cambiarlos.",
  );
  for (const row of rows) {
    const change = wanted.get(row.id);
    if (!change || !samePrices(row, change.before)) {
      fail(409, `El precio de "${row.name}" cambió. Vuelve a ver los precios antes de cambiarlos.`);
    }
    if (samePrices(change.before, change.after)) fail(400, `El precio de "${row.name}" no cambia.`);
    checkPrices(change.after);
  }
  const values = products.map(
    ({ id, after }) => sql`(${id}::uuid, ${after.listPrice}::numeric, ${after.minPrice}::numeric)`,
  );
  const updated = await tx
    .update(product)
    .set({ listPrice: sql`price.list`, minPrice: sql`price.min` })
    .from(sql`(values ${sql.join(values, sql`, `)}) as price (id, list, min)`)
    .where(and(eq(product.tenantId, tenantId), sql`${product.id} = price.id`))
    .returning(getTableColumns(product));
  const changed = new Map(updated.map((row) => [row.id, row]));
  await audit(
    ...rows.map((row) => ({
      action: "product.updated",
      entity: "product",
      entityId: row.id,
      before: row,
      after: changed.get(row.id),
    })),
  );
  return { updated: updated.length };
}

/** Soft delete, only for a product that was never used. The others are deactivated. */
export async function deleteProduct({ tx, tenantId, userId, audit }: Write, id: string): Promise<void> {
  const before = await lockRow(tx, product, tenantId, id, PRODUCT_NOT_FOUND);
  if (await wasUsed(tx, tenantId, id)) {
    fail(409, "No puedes eliminar el producto porque ya tiene movimientos. Desactívalo.");
  }
  if (await inDraft(tx, tenantId, eq(purchaseLine.productId, id))) {
    fail(409, "No puedes eliminar el producto porque está en un borrador de compra. Quítalo de ahí primero.");
  }
  const [after] = await tx
    .update(product)
    .set({ deletedAt: new Date(), deletedBy: userId })
    .where(and(eq(product.tenantId, tenantId), eq(product.id, id)))
    .returning();
  await audit({ action: "product.deleted", entity: "product", entityId: id, before, after });
}

/**
 * For whoever moves stock or issues documents: reads the products of the lines, with their unit, and
 * keeps them from being deactivated, deleted or changed until the transaction ends. Always in id
 * order. Sales of the same product do not wait for each other; purchases, which then call
 * `recordLastCosts`, pass "no key update".
 *
 * What a register already sold is accepted whatever happened to the product: `includeInactive`.
 */
export async function holdProducts(
  tx: Transaction,
  tenantId: string,
  ids: readonly string[],
  { lock = "share", includeInactive = false }: { lock?: "share" | "no key update"; includeInactive?: boolean } = {},
): Promise<Map<string, ProductRow & { unit: Product["unit"] }>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map();
  const rows = await tx
    .select()
    .from(product)
    .where(
      and(
        eq(product.tenantId, tenantId),
        inArray(product.id, wanted),
        includeInactive ? undefined : isNull(product.deletedAt),
      ),
    )
    .orderBy(product.id)
    .for(lock);
  if (rows.length !== wanted.length) fail(404, PRODUCT_NOT_FOUND);
  const inactive = includeInactive ? undefined : rows.find((row) => !row.active);
  if (inactive) fail(409, `El producto "${inactive.name}" está desactivado.`);
  // Not a join: if the unit changed while waiting for the lock, Postgres would leave the product out.
  const unitRows = await tx
    .select({ id: unit.id, name: unit.name, sunatCode: unit.sunatCode })
    .from(unit)
    .where(
      and(
        eq(unit.tenantId, tenantId),
        inArray(
          unit.id,
          rows.map((row) => row.unitId),
        ),
      ),
    );
  const unitById = new Map(unitRows.map((row) => [row.id, row]));
  return new Map(
    rows.map((row) => {
      const found = unitById.get(row.unitId);
      if (!found) throw new Error("The unit of a product is missing");
      return [row.id, { ...row, unit: found }];
    }),
  );
}

/** The only way to change what products cost, for purchases. Without IGV. One statement, however many they are. */
export async function recordLastCosts(
  { tx, tenantId, audit }: Write,
  costs: ReadonlyMap<string, { pen: string | null; usd: string | null }>,
): Promise<void> {
  if (costs.size === 0) return;
  const before = await lockRows(tx, product, tenantId, [...costs.keys()], PRODUCT_NOT_FOUND);
  const rounded = (cost: string | null | undefined) => (cost ? toUnitPrice(cost) : null);
  const values = [...costs].map(
    ([id, { pen, usd }]) => sql`(${id}::uuid, ${rounded(pen)}::numeric, ${rounded(usd)}::numeric)`,
  );
  const after = await tx
    .update(product)
    .set({ lastCostPen: sql`cost.pen`, lastCostUsd: sql`cost.usd` })
    .from(sql`(values ${sql.join(values, sql`, `)}) as cost (id, pen, usd)`)
    .where(and(eq(product.tenantId, tenantId), sql`${product.id} = cost.id`))
    .returning(getTableColumns(product));
  const changed = new Map(after.map((row) => [row.id, row]));
  await audit(
    ...before.map((row) => ({
      action: "product.updated",
      entity: "product",
      entityId: row.id,
      before: row,
      after: changed.get(row.id),
    })),
  );
}
