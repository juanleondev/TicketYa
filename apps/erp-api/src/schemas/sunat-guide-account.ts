import { z } from "zod";

/** Both are created in SUNAT's SOL menu, "Credenciales de API SUNAT". */
export const saveSunatGuideAccountRequestSchema = z.strictObject({
  clientId: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{8,100}$/),
  clientSecret: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^\P{Cc}+$/u),
});
export type SaveSunatGuideAccountRequest = z.infer<typeof saveSunatGuideAccountRequestSchema>;

/** Never the secret: once saved, nobody can read it. */
export const sunatGuideAccountResponseSchema = z.object({
  sunatGuideAccount: z.object({
    clientId: z.string(),
    /** Why guides cannot be sent with it. In both cases it has to be saved again. */
    problem: z.enum(["ruc_changed", "unreadable"]).nullable(),
  }),
});
export type SunatGuideAccountResponse = z.infer<typeof sunatGuideAccountResponseSchema>;
