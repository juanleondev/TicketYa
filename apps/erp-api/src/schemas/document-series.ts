import { z } from "zod";
import { changesOf } from "./fields";

/** First letter SUNAT asks for in each type of document. The other three are letters or digits. */
export const SERIES_PREFIX = {
  factura: "F",
  boleta: "B",
  factura_credit_note: "F",
  boleta_credit_note: "B",
  despatch_guide: "T",
} as const;

export const MAX_DOCUMENT_NUMBER = 99_999_999;

export const documentTypeSchema = z.enum([
  "factura",
  "boleta",
  "factura_credit_note",
  "boleta_credit_note",
  "despatch_guide",
]);
export type DocumentType = z.infer<typeof documentTypeSchema>;

const numberSchema = z.number().int().min(1).max(MAX_DOCUMENT_NUMBER);

export const createSeriesRequestSchema = z
  .object({
    branchId: z.uuid().toLowerCase(),
    type: documentTypeSchema,
    series: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z][0-9A-Z]{3}$/),
    /** 1 by default, or the one it had if it was deleted. More only if another system used it and no longer does. */
    nextNumber: numberSchema.optional(),
  })
  .refine(({ type, series }) => series.startsWith(SERIES_PREFIX[type]), { path: ["series"] });
export type CreateSeriesRequest = z.infer<typeof createSeriesRequestSchema>;

export const updateSeriesRequestSchema = changesOf(z.object({ nextNumber: numberSchema, active: z.boolean() }));
export type UpdateSeriesRequest = z.infer<typeof updateSeriesRequestSchema>;

export const seriesSchema = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  type: documentTypeSchema,
  series: z.string(),
  /** `MAX_DOCUMENT_NUMBER + 1` when the series is used up. */
  nextNumber: z.number().int(),
  /** Null while no document has used it: only then can it be deleted or go back. */
  lastNumber: z.number().int().nullable(),
  active: z.boolean(),
});
export const seriesResponseSchema = z.object({ series: seriesSchema });
export type SeriesResponse = z.infer<typeof seriesResponseSchema>;
export const seriesListResponseSchema = z.object({ series: z.array(seriesSchema) });
export type SeriesListResponse = z.infer<typeof seriesListResponseSchema>;
