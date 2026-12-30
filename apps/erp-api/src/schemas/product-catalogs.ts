import { z } from "zod";
import { changesOf } from "./fields";

// Lengths are those of the catalog message to TicketYa (`@ticketya/contracts`).
const nameSchema = z.string().trim().min(1).max(120);
const uuid = z.uuid().toLowerCase();

/** Families and brands: only a name. */
export const catalogNameRequestSchema = z.object({ name: nameSchema });
export type CatalogNameRequest = z.infer<typeof catalogNameRequestSchema>;

export const createGroupRequestSchema = z.object({ familyId: uuid, name: nameSchema });
/** Strict: a group never changes its family, and ignoring that would look like it did. */
export const updateGroupRequestSchema = z.strictObject({ name: nameSchema });
export const groupListQuerySchema = z.object({ familyId: uuid.optional() });

export const createUnitRequestSchema = z.object({
  name: z.string().trim().min(1).max(32),
  /** SUNAT Catalog 03: NIU, KGM, MTR... */
  sunatCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{2,3}$/),
});
export const updateUnitRequestSchema = changesOf(createUnitRequestSchema);

export const familySchema = z.object({ id: z.uuid(), name: z.string() });
export const familyResponseSchema = z.object({ family: familySchema });
export type FamilyResponse = z.infer<typeof familyResponseSchema>;
export const familiesResponseSchema = z.object({ families: z.array(familySchema) });
export type FamiliesResponse = z.infer<typeof familiesResponseSchema>;

export const groupSchema = z.object({ id: z.uuid(), familyId: z.uuid(), name: z.string() });
export const groupResponseSchema = z.object({ group: groupSchema });
export type GroupResponse = z.infer<typeof groupResponseSchema>;
export const groupsResponseSchema = z.object({ groups: z.array(groupSchema) });
export type GroupsResponse = z.infer<typeof groupsResponseSchema>;

export const brandSchema = z.object({ id: z.uuid(), name: z.string() });
export const brandResponseSchema = z.object({ brand: brandSchema });
export type BrandResponse = z.infer<typeof brandResponseSchema>;
export const brandsResponseSchema = z.object({ brands: z.array(brandSchema) });
export type BrandsResponse = z.infer<typeof brandsResponseSchema>;

export const unitSchema = z.object({ id: z.uuid(), name: z.string(), sunatCode: z.string() });
export const unitResponseSchema = z.object({ unit: unitSchema });
export type UnitResponse = z.infer<typeof unitResponseSchema>;
export const unitsResponseSchema = z.object({ units: z.array(unitSchema) });
export type UnitsResponse = z.infer<typeof unitsResponseSchema>;
