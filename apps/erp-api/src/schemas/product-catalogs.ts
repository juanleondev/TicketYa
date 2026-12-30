import { z } from "zod";
import { changesOf } from "./fields";

// Lengths are those of the catalog message to TicketYa (`@ticketya/contracts`).
/** Names pasted from a spreadsheet: one that looks the same must be the same for the unique index. */
const cleanName = (max: number) =>
  z
    .string()
    .transform((value) => value.normalize("NFC").replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1).max(max));
const nameSchema = cleanName(120);
const uuid = z.uuid().toLowerCase();

/** Families and brands: only a name. */
export const catalogNameRequestSchema = z.object({ name: nameSchema });
export type CatalogNameRequest = z.infer<typeof catalogNameRequestSchema>;

export const createGroupRequestSchema = z.object({ familyId: uuid, name: nameSchema });
/** Strict: a group never changes its family, and ignoring that would look like it did. */
export const updateGroupRequestSchema = z.strictObject({ name: nameSchema });
export const groupListQuerySchema = z.object({ familyId: uuid.optional() });

/**
 * The codes of SUNAT's Catalog 03 (UN/ECE Recommendation 20, thousands of them) that a shop uses. Only
 * these are accepted: a made-up one, such as "UND", would be noticed when SUNAT gets the document.
 */
export const SUNAT_UNITS = {
  NIU: "Unidad (bienes)",
  ZZ: "Unidad (servicios)",
  C62: "Pieza",
  PR: "Par",
  SET: "Juego",
  KT: "Kit",
  DZN: "Docena",
  CEN: "Ciento",
  MIL: "Millar",
  BX: "Caja",
  PK: "Paquete",
  BG: "Bolsa",
  BO: "Botella",
  CA: "Lata",
  BJ: "Balde",
  CY: "Cilindro",
  RM: "Resma",
  KGM: "Kilogramo",
  GRM: "Gramo",
  TNE: "Tonelada",
  LBR: "Libra",
  ONZ: "Onza",
  LTR: "Litro",
  MLT: "Mililitro",
  GLL: "Galón (EE. UU.)",
  GLI: "Galón (inglés)",
  MTR: "Metro",
  CMT: "Centímetro",
  MMT: "Milímetro",
  KMT: "Kilómetro",
  INH: "Pulgada",
  FOT: "Pie",
  YRD: "Yarda",
  MTK: "Metro cuadrado",
  FTK: "Pie cuadrado",
  MTQ: "Metro cúbico",
  HUR: "Hora",
  DAY: "Día",
} as const;

const SUNAT_CODES = Object.keys(SUNAT_UNITS) as (keyof typeof SUNAT_UNITS)[];

export const createUnitRequestSchema = z.object({
  name: cleanName(32),
  /** A key of `SUNAT_UNITS`. */
  sunatCode: z.string().trim().toUpperCase().pipe(z.enum(SUNAT_CODES)),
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
