import { type DocumentStatusV1, documentStatusV1Schema } from "@ticketya/contracts";
import { z } from "zod";

/** A number that was given to a document, wherever it was seen. */
export interface UsedNumber {
  tenantId: string;
  series: string;
  number: number;
}

/** What `wrangler d1 execute --json` answers to a query. A row that cannot be read stops everything. */
function readRows<T extends z.ZodType>(json: string, row: T, file: string): z.output<T>[] {
  let answer: unknown;
  try {
    answer = JSON.parse(json);
  } catch {
    // Its message quotes the file.
  }
  const schema = z.array(z.object({ success: z.literal(true), results: z.array(row) })).length(1);
  const read = schema.safeParse(answer);
  if (!read.success) throw new Error(`The file of --sales is not the answer to ${file}: see docs/erp/backups.md.`);
  return read.data[0]?.results ?? [];
}

const numberSchema = z.object({
  tenant_id: z.string().min(1),
  series: z.string().regex(/^[A-Z][0-9A-Z]{3}$/),
  number: z.number().int().positive(),
});

export const parseNumbers = (json: string): UsedNumber[] =>
  readRows(json, numberSchema, "numbers.sql").map(({ tenant_id, ...row }) => ({ ...row, tenantId: tenant_id }));

const statusSchema = z.object({
  tenant_id: z.string().min(1),
  status: z
    .string()
    .transform((text, ctx) => {
      try {
        return JSON.parse(text);
      } catch {
        ctx.addIssue({ code: "custom", message: "Not JSON" });
        return z.NEVER;
      }
    })
    .pipe(documentStatusV1Schema),
  links: z.number().int().nonnegative(),
});

export const parseStatuses = (json: string): { tenantId: string; status: DocumentStatusV1; links: number }[] =>
  readRows(json, statusSchema, "documents.sql").map(({ tenant_id, ...row }) => ({ ...row, tenantId: tenant_id }));
