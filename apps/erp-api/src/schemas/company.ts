import { rucSchema } from "@ticketya/shared";
import { z } from "zod";
import { changesOf, nameSchema, optionalText, ubigeoSchema } from "./fields";

const companyFields = z.object({
  ruc: rucSchema,
  legalName: nameSchema,
  /** Fiscal address. */
  address: optionalText(300),
  ubigeo: ubigeoSchema.nullable(),
  /** Sell without stock, with a warning, or refuse it. */
  allowNegativeStock: z.boolean(),
});

export const createCompanyRequestSchema = companyFields.partial({
  address: true,
  ubigeo: true,
  allowNegativeStock: true,
});
export type CreateCompanyRequest = z.infer<typeof createCompanyRequestSchema>;

export const updateCompanyRequestSchema = changesOf(companyFields);
export type UpdateCompanyRequest = z.infer<typeof updateCompanyRequestSchema>;

export const companyResponseSchema = z.object({
  company: companyFields.extend({
    id: z.uuid(),
    /** Changes with the logo, which is at `GET /company/logo`. Null without one. */
    logoId: z.uuid().nullable(),
  }),
});
export type CompanyResponse = z.infer<typeof companyResponseSchema>;

export const LOGO_MAX_BYTES = 256 * 1024;
/** First bytes of each format, in base64. No SVG: it can carry scripts. */
const LOGO_SIGNATURES = { "image/png": "iVBORw0KGg", "image/jpeg": "/9j/" };

export const logoRequestSchema = z
  .object({
    contentType: z.enum(["image/png", "image/jpeg"]),
    /** The file in base64. */
    data: z.base64().max(Math.ceil(LOGO_MAX_BYTES / 3) * 4),
  })
  .refine(
    ({ contentType, data }) =>
      data.startsWith(LOGO_SIGNATURES[contentType]) &&
      (data.length / 4) * 3 - (/=*$/.exec(data)?.[0].length ?? 0) <= LOGO_MAX_BYTES,
    { path: ["data"] },
  );
export type LogoRequest = z.infer<typeof logoRequestSchema>;
