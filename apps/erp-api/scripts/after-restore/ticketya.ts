import { type DocumentStatusV1, documentStatusV1Schema } from "@ticketya/contracts";
import { z } from "zod";

/** What TicketYa keeps of the document of one of its sales. */
export interface KnownSale {
  tenantId: string;
  status: DocumentStatusV1;
}

const answerSchema = z
  .array(
    z.object({
      success: z.literal(true),
      results: z.array(z.object({ tenant_id: z.string().min(1), status: z.string() })),
    }),
  )
  .length(1);

/**
 * Reads the answer of `wrangler d1 execute --json` to the query of docs/erp/backups.md. A row that cannot be
 * read stops everything: its number could be given again.
 */
export function parseKnownSales(json: string): KnownSale[] {
  const answer = answerSchema.safeParse(JSON.parse(json));
  if (!answer.success) throw new Error("The file is not the answer of the query in docs/erp/backups.md.");
  return (answer.data[0]?.results ?? []).map(({ tenant_id, status }, index) => {
    const read = documentStatusV1Schema.safeParse(JSON.parse(status));
    // Never its values: they are of a customer.
    if (!read.success) throw new Error(`Row ${index + 1} of the file is not the status of a document.`);
    return { tenantId: tenant_id, status: read.data };
  });
}
