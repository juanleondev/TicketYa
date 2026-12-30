import { z } from "zod";
import { carrierSchema, driverSchema, isDniRight, plateSchema } from "./despatch-guides";
import { changesOf, cleanText } from "./fields";

// The same fields as in a guide, so that a saved one can go in it as it comes, without its `id`.

export const createCarrierRequestSchema = carrierSchema;
/** Without the default of `mtcNumber`: leaving it out must not clear it. */
export const updateCarrierRequestSchema = changesOf(
  carrierSchema.extend({ mtcNumber: carrierSchema.shape.mtcNumber.unwrap() }),
);
export const savedCarrierSchema = z.object({
  id: z.uuid(),
  ruc: z.string(),
  name: z.string(),
  mtcNumber: z.string().nullable(),
});
export const carrierResponseSchema = z.object({ carrier: savedCarrierSchema });
export type CarrierResponse = z.infer<typeof carrierResponseSchema>;
export const carriersResponseSchema = z.object({ carriers: z.array(savedCarrierSchema) });
export type CarriersResponse = z.infer<typeof carriersResponseSchema>;

export const createDriverRequestSchema = driverSchema.refine(isDniRight, { path: ["idNumber"] });
/** The type and the number of the identity document change together. */
export const updateDriverRequestSchema = changesOf(driverSchema)
  .refine(({ idType, idNumber }) => (idType === undefined) === (idNumber === undefined), { path: ["idNumber"] })
  .refine(isDniRight, { path: ["idNumber"] });
export const savedDriverSchema = z.object({
  id: z.uuid(),
  idType: z.enum(["dni", "ce", "passport"]),
  idNumber: z.string(),
  firstNames: z.string(),
  lastNames: z.string(),
  licence: z.string(),
});
export const driverResponseSchema = z.object({ driver: savedDriverSchema });
export type DriverResponse = z.infer<typeof driverResponseSchema>;
export const driversResponseSchema = z.object({ drivers: z.array(savedDriverSchema) });
export type DriversResponse = z.infer<typeof driversResponseSchema>;

export const createVehicleRequestSchema = z.strictObject({
  plate: plateSchema,
  description: cleanText(100).nullable().optional(),
});
export const updateVehicleRequestSchema = changesOf(createVehicleRequestSchema);
export const savedVehicleSchema = z.object({ id: z.uuid(), plate: z.string(), description: z.string().nullable() });
export const vehicleResponseSchema = z.object({ vehicle: savedVehicleSchema });
export type VehicleResponse = z.infer<typeof vehicleResponseSchema>;
export const vehiclesResponseSchema = z.object({ vehicles: z.array(savedVehicleSchema) });
export type VehiclesResponse = z.infer<typeof vehiclesResponseSchema>;
