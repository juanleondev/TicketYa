import { type ProductInput, productInputSchema, toCents } from "@ticketya/shared";

type Row = Record<string, unknown>;

const optionalString = (value: unknown) =>
  value === null || value === undefined || String(value).trim() === "" ? null : String(value).trim();

/** Converts a SQL Server row (aliased to ProductInput names) into a validated ProductInput. */
export function mapRow(row: Row): ProductInput {
  return productInputSchema.parse({
    externalId: String(row.externalId).trim(),
    sku: optionalString(row.sku),
    barcode: optionalString(row.barcode),
    alias: optionalString(row.alias),
    name: String(row.name ?? "").trim(),
    description: optionalString(row.description),
    brand: optionalString(row.brand),
    category: optionalString(row.category),
    unit: optionalString(row.unit),
    // Source prices are decimal soles.
    price: toCents(Number(row.price ?? 0)),
    active: row.active === undefined || row.active === null ? true : Boolean(row.active),
    sourceUpdatedAt: row.sourceUpdatedAt instanceof Date ? row.sourceUpdatedAt.toISOString() : null,
  });
}
