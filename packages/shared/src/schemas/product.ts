import { z } from "zod";

const cents = z.number().int().nonnegative();

/** Product as received from a store connector (SQL Server agent or REST adapter). */
export const productInputSchema = z.object({
  externalId: z.string().min(1).max(128),
  sku: z.string().max(64).nullish(),
  barcode: z.string().max(64).nullish(),
  /** Second code of the product in the source system, e.g. the supplier's code. Searchable. */
  alias: z.string().max(64).nullish(),
  name: z.string().min(1).max(300),
  description: z.string().max(2000).nullish(),
  brand: z.string().max(120).nullish(),
  category: z.string().max(120).nullish(),
  unit: z.string().max(32).nullish(),
  /** Always in soles. */
  price: cents,
  /** Original price in US cents when the source sells it in dollars; `price` is then its conversion. */
  priceUsd: cents.nullish(),
  active: z.boolean().default(true),
  sourceUpdatedAt: z.iso.datetime({ offset: true }).nullish(),
});
export type ProductInput = z.infer<typeof productInputSchema>;

/** Product as synced to registers. */
export const productSchema = z.object({
  id: z.string(),
  externalId: z.string(),
  sku: z.string().nullable(),
  barcode: z.string().nullable(),
  alias: z.string().nullable(),
  name: z.string(),
  brand: z.string().nullable(),
  category: z.string().nullable(),
  unit: z.string().nullable(),
  price: cents,
  /** Original price in US cents when the source has it in dollars. */
  priceUsd: cents.nullable(),
  active: z.boolean(),
  deleted: z.boolean(),
  version: z.number().int(),
});
export type Product = z.infer<typeof productSchema>;
