import { rucSchema } from "@ticketya/shared";
import { z } from "zod";

export const createCompanyRequestSchema = z.object({
  ruc: rucSchema,
  legalName: z.string().trim().min(1).max(200),
});
export type CreateCompanyRequest = z.infer<typeof createCompanyRequestSchema>;

export const updateCompanyRequestSchema = createCompanyRequestSchema
  .partial()
  .refine((changes) => Object.values(changes).some((value) => value !== undefined));
export type UpdateCompanyRequest = z.infer<typeof updateCompanyRequestSchema>;

export const companyResponseSchema = z.object({
  company: z.object({
    id: z.uuid(),
    ruc: rucSchema,
    legalName: z.string(),
  }),
});
export type CompanyResponse = z.infer<typeof companyResponseSchema>;
