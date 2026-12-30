import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { conflicts, fail } from "../lib/errors";
import { lockRow } from "../lib/transaction";
import type { Write } from "../lib/write";
import { isServiceUnit } from "../schemas/product-catalogs";

const { brand, carrier, driver, product, productFamily, productGroup, unit, vehicle } = schema;
type CatalogTable =
  | typeof productFamily
  | typeof productGroup
  | typeof brand
  | typeof unit
  | typeof carrier
  | typeof driver
  | typeof vehicle;

interface Catalog<T extends CatalogTable> {
  table: T;
  sortBy: PgColumn[];
  /** Name of the table, for the audit log. */
  entity: string;
  notFound: string;
  /** Unique index and the message when it rejects a name. */
  duplicate: Record<string, string>;
  /** Why it cannot be deleted while `isUsed`. */
  inUse: string;
  /** Rows that are not deleted and point to it. Whoever adds one locks this row first. */
  isUsed: (tx: Transaction, tenantId: string, id: string) => Promise<boolean>;
}

/** The operations of a short list of the company: families, brands, units, carriers... */
export function catalogOf<T extends CatalogTable>(options: Catalog<T>) {
  const { entity, notFound, inUse, isUsed } = options;
  const table = options.table as CatalogTable;
  type Row = T["$inferSelect"];
  type Values = Omit<T["$inferInsert"], "id" | "tenantId" | "createdAt" | "updatedAt" | "deletedAt" | "deletedBy">;
  const onConflict = conflicts(options.duplicate);

  async function change({ tx }: Write, id: string, values: object): Promise<Row> {
    const [after] = await tx
      .update(table as PgTable)
      .set(values)
      .where(eq(table.id, id))
      .returning()
      .catch(onConflict);
    if (!after) throw new Error(`The ${entity} was not updated`);
    return after as Row;
  }

  return {
    notFound,

    /** In Spanish alphabetical order. */
    async list(db: Database, tenantId: string, filter?: SQL): Promise<Row[]> {
      const rows = await db
        .select()
        .from(table as PgTable)
        .where(and(eq(table.tenantId, tenantId), isNull(table.deletedAt), filter))
        .orderBy(...options.sortBy.map((column) => sql`${column} collate "es-x-icu"`), table.id);
      return rows as Row[];
    },

    async create({ tx, tenantId, audit }: Write, values: Values): Promise<Row> {
      const [row] = await tx
        .insert(table as PgTable)
        .values({ ...values, tenantId })
        .returning()
        .catch(onConflict);
      if (!row) throw new Error(`The ${entity} was not inserted`);
      await audit({ action: `${entity}.created`, entity, entityId: (row as Row).id, after: row });
      return row as Row;
    },

    async update(w: Write, id: string, values: Partial<Values>): Promise<Row> {
      const before = await lockRow(w.tx, table, w.tenantId, id, notFound);
      const after = await change(w, id, values);
      await w.audit({ action: `${entity}.updated`, entity, entityId: id, before, after });
      return after;
    },

    /** Soft delete, only while nothing uses it. */
    async remove(w: Write, id: string): Promise<void> {
      const before = await lockRow(w.tx, table, w.tenantId, id, notFound);
      if (await isUsed(w.tx, w.tenantId, id)) fail(409, inUse);
      const after = await change(w, id, { deletedAt: new Date(), deletedBy: w.userId });
      await w.audit({ action: `${entity}.deleted`, entity, entityId: id, before, after });
    },
  };
}

const hasProducts =
  (column: typeof product.familyId | typeof product.groupId | typeof product.brandId | typeof product.unitId) =>
  async (tx: Transaction, tenantId: string, id: string) =>
    (await tx.$count(product, and(eq(product.tenantId, tenantId), eq(column, id), isNull(product.deletedAt)))) > 0;

const hasGroups = async (tx: Transaction, tenantId: string, familyId: string) =>
  (await tx.$count(
    productGroup,
    and(eq(productGroup.tenantId, tenantId), eq(productGroup.familyId, familyId), isNull(productGroup.deletedAt)),
  )) > 0;

export const families = catalogOf({
  table: productFamily,
  sortBy: [productFamily.name],
  entity: "product_family",
  notFound: "Familia no encontrada.",
  duplicate: { product_family_name_idx: "Ya tienes una familia con ese nombre." },
  inUse: "No puedes eliminar la familia porque tiene grupos o productos.",
  isUsed: async (...args) => (await hasGroups(...args)) || (await hasProducts(product.familyId)(...args)),
});

export const groups = catalogOf({
  table: productGroup,
  sortBy: [productGroup.name],
  entity: "product_group",
  notFound: "Grupo no encontrado.",
  duplicate: { product_group_name_idx: "Esta familia ya tiene un grupo con ese nombre." },
  inUse: "No puedes eliminar el grupo porque tiene productos.",
  isUsed: hasProducts(product.groupId),
});

export const brands = catalogOf({
  table: brand,
  sortBy: [brand.name],
  entity: "brand",
  notFound: "Marca no encontrada.",
  duplicate: { brand_name_idx: "Ya tienes una marca con ese nombre." },
  inUse: "No puedes eliminar la marca porque tiene productos.",
  isUsed: hasProducts(product.brandId),
});

const unitCatalog = catalogOf({
  table: unit,
  sortBy: [unit.name],
  entity: "unit",
  notFound: "Unidad no encontrada.",
  duplicate: { unit_name_idx: "Ya tienes una unidad con ese nombre." },
  inUse: "No puedes eliminar la unidad porque tiene productos.",
  isUsed: hasProducts(product.unitId),
});

export const units: typeof unitCatalog = {
  ...unitCatalog,
  /** Goods have stock and services do not, so the products of a unit cannot go from one to the other. */
  async update(w, id, values) {
    const before = await lockRow(w.tx, unit, w.tenantId, id, unitCatalog.notFound);
    const { sunatCode = before.sunatCode } = values;
    const changes = isServiceUnit(sunatCode) !== isServiceUnit(before.sunatCode);
    if (changes && (await hasProducts(product.unitId)(w.tx, w.tenantId, id))) {
      fail(409, "La unidad ya tiene productos: no puede pasar de bienes a servicios ni al revés. Crea otra.");
    }
    return unitCatalog.update(w, id, values);
  },
};

export const listGroups = (db: Database, tenantId: string, familyId?: string) =>
  groups.list(db, tenantId, familyId ? eq(productGroup.familyId, familyId) : undefined);

export async function createGroup(w: Write, input: { familyId: string; name: string }) {
  await lockRow(w.tx, productFamily, w.tenantId, input.familyId, families.notFound);
  return groups.create(w, input);
}

const DEFAULT_UNITS = [
  ["Unidad", "NIU"],
  ["Kilogramo", "KGM"],
  ["Metro", "MTR"],
  ["Litro", "LTR"],
  ["Galón", "GLL"],
  ["Caja", "BX"],
  ["Paquete", "PK"],
  ["Juego", "SET"],
  ["Par", "PR"],
] as const;

/** The usual ones, so that a new company can add products right away. */
export async function addDefaultUnits(w: Write) {
  for (const [name, sunatCode] of DEFAULT_UNITS) await units.create(w, { name, sunatCode });
}
