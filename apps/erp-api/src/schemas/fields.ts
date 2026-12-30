import { limaDateSchema } from "@ticketya/shared";
import { z } from "zod";

export const nameSchema = z.string().trim().min(1).max(200);
/**
 * Text for a unique index. Pasted from a spreadsheet or a web page it can carry invisible characters
 * and odd spaces: two values that look the same must be the same.
 */
export const cleanText = (max: number) =>
  z
    .string()
    .transform((value) =>
      value
        .normalize("NFC")
        .replace(/\p{Cf}/gu, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .pipe(z.string().min(1).max(max));
/** Optional text: `null` clears it. */
export const optionalText = (max: number) => z.string().trim().min(1).max(max).nullable();
/** INEI code of a district. The first two digits are the department, 01 to 25. */
export const ubigeoSchema = z.string().regex(/^(0[1-9]|1\d|2[0-5])\d{4}$/);
/** A Lima day for a filter. Postgres and our time helpers fail with the first and last years of the calendar. */
export const daySchema = limaDateSchema.refine((day) => day >= "1900" && day <= "2100-12-31");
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

/**
 * For goods that came in or went out at a moment nobody wrote down. Needed only when someone counted them at about that
 * time, and without it the answer is a 409 with `countedProductsSchema`.
 */
export const countedAnswer = {
  /** Which of the counts of the 409 already included it, `[]` for none. With its `countsSeen`. */
  seenIn: z
    .array(z.strictObject({ productId: z.uuid().toLowerCase(), countNumber: z.number().int().positive() }))
    .max(1000)
    .optional(),
  /** The same, by product. Not enough for one that is there with two counts. */
  countedProductIds: z.array(z.uuid().toLowerCase()).max(500).optional(),
  /** The one of the 409 that asked. If there are other counts since then, it asks again. */
  countsSeen: z.string().max(100).optional(),
};
export type CountedAnswer = z.infer<z.ZodObject<typeof countedAnswer>>;

/** Beside the `error` of that 409: the counts to ask about. A product has two if one was applied and another is open. */
export const countedProductsSchema = z.object({
  countsSeen: z.string(),
  countedProducts: z
    .array(
      z.object({
        id: z.uuid(),
        code: z.string(),
        name: z.string(),
        countNumber: z.number().int(),
        countedAt: z.iso.datetime(),
      }),
    )
    .min(1),
});
export type CountedProducts = z.infer<typeof countedProductsSchema>;
