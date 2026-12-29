/** Contracts of `/api/v1/admin/catalog-shares`: businesses that show each other their products. */
import { z } from "zod";
import { isoDateTimeSchema } from "./common";
import { PAIR_CODE_ALPHABET } from "./voucher";

/** Longer than the phone's code: it lives for a day and opens a whole catalog. */
export const SHARE_CODE_LENGTH = 10;

export const shareCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .transform((code) => code.replace(/[^A-Z0-9]/g, ""))
  .pipe(
    z
      .string()
      .length(SHARE_CODE_LENGTH)
      .regex(new RegExp(`^[${PAIR_CODE_ALPHABET}]+$`)),
  );

export const catalogShareSchema = z.object({
  id: z.string(),
  /** The other business. */
  businessName: z.string(),
  acceptedAt: isoDateTimeSchema,
});
export type CatalogShare = z.infer<typeof catalogShareSchema>;

export const catalogSharesResponseSchema = z.object({ shares: z.array(catalogShareSchema) });
export type CatalogSharesResponse = z.infer<typeof catalogSharesResponseSchema>;

/** `POST /invites`: a one-time code for the owner of the other business. */
export const shareInviteResponseSchema = z.object({ code: z.string(), expiresAt: isoDateTimeSchema });
export type ShareInviteResponse = z.infer<typeof shareInviteResponseSchema>;

export const shareCodeRequestSchema = z.object({ code: shareCodeSchema });

/** `POST /lookup`: who sent the code, to be checked before accepting it. */
export const shareLookupResponseSchema = z.object({ businessName: z.string() });
export type ShareLookupResponse = z.infer<typeof shareLookupResponseSchema>;
