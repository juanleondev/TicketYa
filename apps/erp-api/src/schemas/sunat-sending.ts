import { isoDateTimeSchema } from "@ticketya/shared";
import { z } from "zod";

export const issueSchema = z.object({ code: z.string(), message: z.string() });

/** Where a document is with SUNAT. The states and outcomes are in docs/erp/einvoicing.md. */
export const documentSendingSchema = z.object({
  status: z.string(),
  /** Not before then. Null when nothing else will be tried by itself. */
  nextTryAt: isoDateTimeSchema.nullable(),
  /** The sending of the whole business is stopped until its owner resumes it. */
  paused: z.boolean(),
  /** Digest of the signature of the file that SUNAT has, for the printed document. Null until one is sent. */
  hash: z.string().nullable(),
  /** Oldest first. */
  attempts: z.array(
    z.object({
      id: z.uuid(),
      /** `lookup` only asks for it. */
      kind: z.enum(["send", "lookup"]),
      at: isoDateTimeSchema,
      /** Null while there is no answer. */
      outcome: z.string().nullable(),
      answeredAt: isoDateTimeSchema.nullable(),
      /** What SUNAT said: errors, or observations if it was accepted. */
      issues: z.array(issueSchema),
      /** SUNAT's signed answer (CDR) is saved. */
      hasReceipt: z.boolean(),
    }),
  ),
});
export type DocumentSending = z.infer<typeof documentSendingSchema>;
export type DocumentSendingResponse = { sending: DocumentSending };

export const closeDocumentRequestSchema = z.object({
  /**
   * `expired`: its days to be sent are over. `cancelled`: the sale was cancelled and the customer never got the
   * document. `superseded`: the sale stands, and is issued again under a new number. `accepted`, only for a `conflict`: what SUNAT has is this document.
   */
  as: z.enum(["expired", "cancelled", "superseded", "accepted"]),
  reason: z.string().trim().min(1).max(500),
  /** Whoever closes it looked its number up in SUNAT's portal. */
  checkedInSunat: z.boolean().default(false),
  /** Otherwise they come back to the stock now. It matters when somebody counted them after the sale. */
  goodsNeverLeft: z.boolean().default(false),
});
export type CloseDocumentRequest = z.output<typeof closeDocumentRequestSchema>;

export const sunatSendingSchema = z.object({
  /** Null while it works. */
  pause: z.object({ since: isoDateTimeSchema, issues: z.array(issueSchema) }).nullable(),
  /** How many documents are in each state that is not final. States without any are left out. */
  unresolved: z.record(z.string(), z.number().int()),
});
export type SunatSending = z.infer<typeof sunatSendingSchema>;
export type SunatSendingResponse = { sending: SunatSending };
