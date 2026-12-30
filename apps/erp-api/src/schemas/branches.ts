import { z } from "zod";
import { changesOf, nameSchema, optionalText, ubigeoSchema } from "./fields";

const branchFields = z.object({
  name: nameSchema,
  /** SUNAT code of the address in the company's RUC. `0000` is the fiscal address. */
  establishmentCode: z.string().regex(/^\d{4}$/),
  address: optionalText(300),
  ubigeo: ubigeoSchema.nullable(),
  phone: optionalText(50),
  /** Id of the TicketYa store whose sales belong to this branch. */
  storeId: optionalText(128),
});

export const createBranchRequestSchema = branchFields.partial({
  address: true,
  ubigeo: true,
  phone: true,
  storeId: true,
});
export type CreateBranchRequest = z.infer<typeof createBranchRequestSchema>;

export const updateBranchRequestSchema = changesOf(branchFields.extend({ active: z.boolean() }));
export type UpdateBranchRequest = z.infer<typeof updateBranchRequestSchema>;

export const branchSchema = branchFields.extend({ id: z.uuid(), active: z.boolean() });
export const branchResponseSchema = z.object({ branch: branchSchema });
export type BranchResponse = z.infer<typeof branchResponseSchema>;
export const branchesResponseSchema = z.object({ branches: z.array(branchSchema) });
export type BranchesResponse = z.infer<typeof branchesResponseSchema>;
