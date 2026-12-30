import { z } from "zod";

export const nameSchema = z.string().trim().min(1).max(200);
/** Optional text: `null` clears it. */
export const optionalText = (max: number) => z.string().trim().min(1).max(max).nullable();
/** INEI code of a district. The first two digits are the department, 01 to 25. */
export const ubigeoSchema = z.string().regex(/^(0[1-9]|1\d|2[0-5])\d{4}$/);
export const idParamSchema = z.object({ id: z.uuid().toLowerCase() });

/** Lists leave out what is inactive, unless asked. */
export const listQuerySchema = z.object({
  includeInactive: z.enum(["true", "false"]).default("false"),
});
export const branchListQuerySchema = listQuerySchema.extend({ branchId: z.uuid().optional() });
export type BranchListQuery = z.infer<typeof branchListQuerySchema>;

/** A PATCH body: every field optional, at least one present. */
export function changesOf<T extends z.ZodRawShape>(schema: z.ZodObject<T>) {
  return schema.partial().refine((changes) => Object.values(changes).some((value) => value !== undefined));
}
