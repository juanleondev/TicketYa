import { z } from "zod";

/** A number that was given to a document, wherever it was seen. */
export interface UsedNumber {
  tenantId: string;
  series: string;
  number: number;
}

const answerSchema = z
  .array(
    z.object({
      success: z.literal(true),
      results: z.array(
        z.object({
          tenant_id: z.string().min(1),
          series: z.string().regex(/^[A-Z][0-9A-Z]{3}$/),
          number: z.number().int().positive(),
        }),
      ),
    }),
  )
  .length(1);

/** Reads what `wrangler d1 execute --json` answers to `numbers.sql`. A row that cannot be read stops everything. */
export function parseNumbers(json: string): UsedNumber[] {
  let answer: unknown;
  try {
    answer = JSON.parse(json);
  } catch {
    // Its message quotes the file.
  }
  const read = answerSchema.safeParse(answer);
  if (!read.success) throw new Error("The file of --sales is not the answer to numbers.sql: see docs/erp/backups.md.");
  return (read.data[0]?.results ?? []).map(({ tenant_id, ...row }) => ({ ...row, tenantId: tenant_id }));
}
