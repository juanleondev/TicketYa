/**
 * Payment voucher photos and the phone linked to a register to take them.
 * See docs/mvp-contract.md ("POS: payment vouchers" and "Linked phone").
 */
import { z } from "zod";
import { isoDateTimeSchema } from "./common";

/** Photos are resized on the device before upload; this only stops oversized files. */
export const VOUCHER_MAX_BYTES = 2 * 1024 * 1024;
export const VOUCHER_CONTENT_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type VoucherContentType = (typeof VOUCHER_CONTENT_TYPES)[number];

/** Multipart body of `PUT .../vouchers/:id` (field `file`). */
export const voucherUploadFormSchema = z.object({
  file: z
    .instanceof(File)
    .refine((file) => file.size > 0 && file.size <= VOUCHER_MAX_BYTES, "Voucher photo must be at most 2 MB")
    .refine(
      (file) => (VOUCHER_CONTENT_TYPES as readonly string[]).includes(file.type),
      "Voucher photo must be a JPEG, PNG or WebP image",
    ),
});
export type VoucherUploadForm = z.infer<typeof voucherUploadFormSchema>;

export const voucherIdParamSchema = z.object({ id: z.uuid() });

export const voucherSourceSchema = z.enum(["register", "phone"]);
export type VoucherSource = z.infer<typeof voucherSourceSchema>;

export const voucherSchema = z.object({
  id: z.string(),
  source: voucherSourceSchema,
  createdAt: isoDateTimeSchema,
});
export type Voucher = z.infer<typeof voucherSchema>;

export const voucherResponseSchema = z.object({ voucher: voucherSchema });
export type VoucherResponse = z.infer<typeof voucherResponseSchema>;

/** `GET /pos/vouchers`: photos the linked phone sent to this register after `since`. */
export const posVoucherInboxQuerySchema = z.object({
  since: isoDateTimeSchema,
});
export type PosVoucherInboxQuery = z.infer<typeof posVoucherInboxQuerySchema>;

export const posVoucherInboxResponseSchema = z.object({
  /** Newest first, at most 10. */
  vouchers: z.array(voucherSchema),
});
export type PosVoucherInboxResponse = z.infer<typeof posVoucherInboxResponseSchema>;

// ---------------------------------------------------------------------------
// Linked phone

/** Pairing code alphabet: no 0/O or 1/I, so it can also be typed by hand. */
export const PAIR_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const PAIR_CODE_LENGTH = 6;

export const pairCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .transform((code) => code.replace(/[^A-Z0-9]/g, ""))
  .pipe(z.string().length(PAIR_CODE_LENGTH));

export const companionStatusSchema = z.object({
  /** `none`: no phone; `pairing`: a code is waiting to be claimed; `linked`: a phone is linked. */
  status: z.enum(["none", "pairing", "linked"]),
  /** Set while `pairing`. */
  pairCodeExpiresAt: isoDateTimeSchema.nullable(),
  /** Set while `linked`: when the phone stops working. */
  expiresAt: isoDateTimeSchema.nullable(),
  /** Server clock, so the register can ask for photos sent after now (`since`). */
  serverTime: isoDateTimeSchema,
});
export type CompanionStatus = z.infer<typeof companionStatusSchema>;

export const companionPairResponseSchema = z.object({
  /** One-time code, shown once; the phone opens `/c#<code>`. */
  code: z.string(),
  status: companionStatusSchema,
});
export type CompanionPairResponse = z.infer<typeof companionPairResponseSchema>;

export const companionClaimRequestSchema = z.object({ code: pairCodeSchema });
export type CompanionClaimRequest = z.input<typeof companionClaimRequestSchema>;

/** What the phone shows about the register it is linked to. */
export const companionInfoSchema = z.object({
  businessName: z.string(),
  storeName: z.string(),
  registerName: z.string(),
  expiresAt: isoDateTimeSchema,
});
export type CompanionInfo = z.infer<typeof companionInfoSchema>;

export const companionClaimResponseSchema = companionInfoSchema.extend({
  /** Phone token, shown once (`Authorization: Bearer <token>` on `/companion/*`). */
  token: z.string(),
});
export type CompanionClaimResponse = z.infer<typeof companionClaimResponseSchema>;
