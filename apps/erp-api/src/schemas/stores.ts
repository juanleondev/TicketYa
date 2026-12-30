import { erpStoreSchema } from "@ticketya/contracts";
import { z } from "zod";

export const storesResponseSchema = z.object({ stores: z.array(erpStoreSchema) });
export type StoresResponse = z.infer<typeof storesResponseSchema>;
