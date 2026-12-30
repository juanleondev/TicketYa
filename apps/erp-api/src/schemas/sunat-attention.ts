import { limaDateSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";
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
  customerName: z.string().nullable(),
  currency: z.enum(["PEN", "USD"]),
  total: z.string(),
  issueDate: limaDateSchema,
  /** Last Lima day on which SUNAT takes it. */
  lastDay: limaDateSchema,
  /** The states are in docs/erp/einvoicing.md. */
  status: z.enum(["pending", "sending", "processing", "unknown", "needs_fix", "conflict", "rejected"]),
  reason: z.enum(ATTENTION_REASONS),
  /** What SUNAT said the last time it gave a reason. */
  issues: z.array(issueSchema),
});
export type AttentionDocument = z.infer<typeof attentionDocumentSchema>;

export const sunatAttentionResponseSchema = pageInfoSchema.extend({
  /**
   * `paused`: nothing is sent until the owner resumes it. Why is in `/sunat-sending`, only for the owner.
   * `not_ready`: nothing is even tried, usually without a certificate that works.
   */
  sending: z.enum(["on", "paused", "not_ready"]),
  /** How many there are of each reason. */
  counts: z.record(z.enum(ATTENTION_REASONS), z.number().int()),
  documents: z.array(attentionDocumentSchema),
});
export type SunatAttentionResponse = z.infer<typeof sunatAttentionResponseSchema>;
