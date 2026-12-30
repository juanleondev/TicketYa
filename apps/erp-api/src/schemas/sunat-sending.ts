import { isoDateTimeSchema, limaDateSchema } from "@ticketya/shared";
import { z } from "zod";

export const issueSchema = z.object({ code: z.string(), message: z.string() });

/** Where a document is with SUNAT. The states and outcomes are in docs/erp/einvoicing.md. */
export const documentSendingSchema = z.object({
  status: z.string(),
  /** Not before then. Null when nothing else will be tried by itself. */
  nextTryAt: isoDateTimeSchema.nullable(),
  /** Last Lima day on which SUNAT takes it. */
  lastDay: limaDateSchema,
  /** The sending of the whole business is stopped until its owner resumes it. */
  paused: z.boolean(),
  /** Digest of the signature of the file that SUNAT has, for the printed document. Null until one is sent. */
  hash: z.string().nullable(),
  /** What can be downloaded: the signed file, and SUNAT's signed answer (CDR). */
  files: z.object({ xml: z.boolean(), cdr: z.boolean() }),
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

const serviceSendingSchema = z.object({
  /** Null while it works. */
  pause: z.object({ since: isoDateTimeSchema, issues: z.array(issueSchema) }).nullable(),
  /** How many documents are in each state that is not final. States without any are left out. */
  unresolved: z.record(z.string(), z.number().int()),
});
/** Guides go to another service, with their own login, so they pause and resume apart. */
export const sunatSendingSchema = serviceSendingSchema.extend({ guides: serviceSendingSchema });
export type SunatSending = z.infer<typeof sunatSendingSchema>;
export type SunatSendingResponse = { sending: SunatSending };
