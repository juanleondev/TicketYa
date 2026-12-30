import { z } from "zod";

/** A PFX takes a few KB, also with the certificates of its issuer. */
export const CERTIFICATE_MAX_BYTES = 64 * 1024;

const passwordSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^\P{Cc}+$/u);

/** What is left out stays as it was. The first time both are needed. */
export const saveSunatAccountRequestSchema = z
  .strictObject({
    certificate: z.strictObject({
      /** The PFX or P12 file, in base64. */
      data: z
        .base64()
        .min(1)
        .max(Math.ceil(CERTIFICATE_MAX_BYTES / 3) * 4),
      /** Some files have none. */
      password: z.union([passwordSchema, z.literal("")]),
    }),
    sol: z.strictObject({
      /** A secondary SOL user, without the RUC. */
      user: z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9]{3,20}$/),
      password: passwordSchema,
    }),
  })
  .partial()
  .refine(({ certificate, sol }) => certificate || sol);
export type SaveSunatAccountRequest = z.infer<typeof saveSunatAccountRequestSchema>;

/** Never the certificate nor a password: once saved, nobody can read them. */
export const sunatAccountResponseSchema = z.object({
  sunatAccount: z.object({
    solUser: z.string(),
    certificate: z.object({
      validFrom: z.iso.datetime(),
      validTo: z.iso.datetime(),
      /** False: the certificate does not show whose it is, and SUNAT may refuse it. */
      namesRuc: z.boolean(),
    }),
    /** Why documents cannot be sent with it. `unreadable`: save the certificate and the SOL login again. */
    problem: z.enum(["expired", "ruc_changed", "unreadable"]).nullable(),
  }),
});
export type SunatAccountResponse = z.infer<typeof sunatAccountResponseSchema>;
