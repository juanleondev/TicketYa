import { limaDateSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";
import { daySchema } from "./fields";
import { ALL_DOCUMENT_TYPES } from "./sales-documents";
import { issueSchema } from "./sunat-sending";

/** Most urgent first. */
export const ATTENTION_REASONS = [
  /** SUNAT has not accepted it, and today or tomorrow is the last day to send it. */
  "due_soon",
  /** The last day passed and SUNAT has not accepted it. */
  "late",
  /** Nothing more happens by itself: rejected, wrong data, or another document has its number. */
  "stopped",
  /** More than an hour without being accepted. */
  "delayed",
] as const;
export type AttentionReason = (typeof ATTENTION_REASONS)[number];

export const sunatAttentionQuerySchema = pageQuerySchema.extend({ branchId: z.uuid().toLowerCase().optional() });
export type SunatAttentionQuery = z.infer<typeof sunatAttentionQuerySchema>;

export const attentionDocumentSchema = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  type: z.enum(ALL_DOCUMENT_TYPES),
  series: z.string(),
  number: z.number().int(),
  /** Null in a boleta without a customer. */
  customerId: z.uuid().nullable(),
  customerName: z.string().nullable(),
  currency: z.enum(["PEN", "USD"]),
  total: z.string(),
  issueDate: limaDateSchema,
  /** Last Lima day on which SUNAT takes it. */
  lastDay: limaDateSchema,
  /** The states are in docs/erp/einvoicing.md. */
  status: z.enum(["pending", "sending", "processing", "unknown", "needs_fix", "conflict", "rejected"]),
  reason: z.enum(ATTENTION_REASONS),
  /** Of a sale of a register, whose document cannot be closed by hand yet: `/sales-documents/:id/close`. */
  fromRegister: z.boolean(),
  /** SUNAT answered the last send that it already has this number, and no lookup has settled whose it is. */
  registered: z.boolean(),
  /** What SUNAT said the last time it gave a reason. */
  issues: z.array(issueSchema),
});
export type AttentionDocument = z.infer<typeof attentionDocumentSchema>;

/** One that its owner must look at. Its document is still valid, so it can be credited once the void is over. */
export const attentionVoidSchema = attentionDocumentSchema
  .pick({ branchId: true, type: true, series: true, number: true, customerName: true, issueDate: true, issues: true })
  .extend({
    documentId: z.uuid(),
    /** Last Lima day on which SUNAT takes the void. */
    lastDay: limaDateSchema,
    /** `refused` and `late` are over. In the first four SUNAT has not answered for a day, or for an hour at the end of the days. */
    status: z.enum(["pending", "sending", "processing", "unknown", "needs_fix", "refused", "late"]),
  });
export type AttentionVoid = z.infer<typeof attentionVoidSchema>;

/** A guide that SUNAT did not accept, or has not accepted some minutes after it was issued: its goods cannot leave. */
export const attentionGuideSchema = attentionDocumentSchema
  .pick({ id: true, branchId: true, series: true, number: true, issueDate: true, lastDay: true, issues: true })
  .extend({
    recipientName: z.string(),
    /** Its goods left the stock when it was issued. If it is never accepted, they come back when the owner closes it. */
    movesStock: z.boolean(),
    /** `rejected` and `expired` are over: only another guide can carry the goods. It stays here until the owner closes it. */
    status: z.enum(["pending", "sending", "processing", "unknown", "needs_fix", "conflict", "rejected", "expired"]),
  });
export type AttentionGuide = z.infer<typeof attentionGuideSchema>;

/**
 * `paused`: nothing is sent until the owner resumes it. Why is in `/sunat-sending`, only for the owner.
 * `not_ready`: nothing is even tried, usually without a certificate that works.
 */
const sendingStateSchema = z.enum(["on", "paused", "not_ready"]);
export type SendingState = z.infer<typeof sendingStateSchema>;

export const sunatAttentionResponseSchema = pageInfoSchema.extend({
  /** Of the documents and their voids. */
  sending: sendingStateSchema,
  /** How many there are of each reason. */
  counts: z.record(z.enum(ATTENTION_REASONS), z.number().int()),
  documents: z.array(attentionDocumentSchema),
  /** Apart from `total`, which is of the documents. */
  voidTotal: z.number().int(),
  /** The first 50, whatever the page. */
  voids: z.array(attentionVoidSchema),
  /** Apart too: they go to another service, with credentials of their own. */
  guides: z.object({
    /** `not_ready` also in a business that never registered those credentials. */
    sending: sendingStateSchema,
    total: z.number().int(),
    /** The newest 50, whatever the page. */
    first: z.array(attentionGuideSchema),
  }),
});
export type SunatAttentionResponse = z.infer<typeof sunatAttentionResponseSchema>;

export const sunatDaysQuerySchema = sunatAttentionQuerySchema
  .extend({ from: daySchema.optional(), to: daySchema.optional() })
  .refine(({ from, to }) => !from || !to || from <= to, { path: ["to"] });
export type SunatDaysQuery = z.infer<typeof sunatDaysQuerySchema>;

/** What was issued on a day against what SUNAT accepted. `issued` is the sum of the others. */
export const sunatDaySchema = z.object({
  day: limaDateSchema,
  issued: z.number().int(),
  /** Also the ones voided later. */
  accepted: z.number().int(),
  rejected: z.number().int(),
  /** Closed by a person without being accepted. */
  closed: z.number().int(),
  /** Still without a final answer. */
  open: z.number().int(),
});
export type SunatDay = z.infer<typeof sunatDaySchema>;
/** Only the days with documents, newest first. */
export const sunatDaysResponseSchema = pageInfoSchema.extend({ days: z.array(sunatDaySchema) });
export type SunatDaysResponse = z.infer<typeof sunatDaysResponseSchema>;
