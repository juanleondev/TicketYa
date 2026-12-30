import { z } from "zod";
import { changesOf, nameSchema } from "./fields";

export const createWarehouseRequestSchema = z.object({ branchId: z.uuid(), name: nameSchema });
export type CreateWarehouseRequest = z.infer<typeof createWarehouseRequestSchema>;

export const updateWarehouseRequestSchema = changesOf(
  z.object({
    name: nameSchema,
    active: z.boolean(),
    /** Only `true`: a branch changes its default by choosing another one. */
    isDefault: z.literal(true),
  }),
);
export type UpdateWarehouseRequest = z.infer<typeof updateWarehouseRequestSchema>;

export const warehouseSchema = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  name: z.string(),
  /** Where the sales of the branch take stock from. */
  isDefault: z.boolean(),
  active: z.boolean(),
});
export const warehouseResponseSchema = z.object({ warehouse: warehouseSchema });
export type WarehouseResponse = z.infer<typeof warehouseResponseSchema>;
export const warehousesResponseSchema = z.object({ warehouses: z.array(warehouseSchema) });
export type WarehousesResponse = z.infer<typeof warehousesResponseSchema>;
