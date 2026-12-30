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

/** `qr`: what the QR of a guide says. SUNAT gives it when it accepts the guide, and only in its CDR. */
export type GuideSending = DocumentSending & { qr: string | null };
export type GuideSendingResponse = { sending: GuideSending };

export const closeDocumentRequestSchema = z.strictObject({
  /**
   * `expired`: its days to be sent are over. `cancelled`: the sale was cancelled and the customer never got the
   * document, or SUNAT rejected it. `superseded`, for a `conflict`, one with wrong data or one that SUNAT rejected: the sale stands, and is
   * issued again under a new number. `accepted`, only for a `conflict`: what SUNAT has is this document.
   */
  as: z.enum(["expired", "cancelled", "superseded", "accepted"]),
  reason: z.string().trim().min(1).max(500),
  /** Whoever closes it looked its number up in SUNAT's portal. */
  checkedInSunat: z.boolean().default(false),
  /**
   * Whether the goods of the sale ever left the shelf. Needed to undo one, and never assumed: somebody may have
   * counted them since. Not for the document of a register sale: its goods left with the sale. If the sale stands and they left, they are `returned` until it is issued again.
   */
  goods: z.enum(["never_left", "returned"]).optional(),
  /** When they were back on the shelf, if it was not now. */
  returnedAt: isoDateTimeSchema.optional(),
});
export type CloseDocumentRequest = z.output<typeof closeDocumentRequestSchema>;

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

export const closeVoidRequestSchema = z.strictObject({
  /** `done`: SUNAT shows the document as voided. `late`: it does not, and nobody will ask for it again. */
  as: z.enum(["done", "late"]),
  reason: z.string().trim().min(1).max(500),
  /** Whoever closes it looked the document up in SUNAT's portal. */
  checkedInSunat: z.boolean().default(false),
});
export type CloseVoidRequest = z.output<typeof closeVoidRequestSchema>;
