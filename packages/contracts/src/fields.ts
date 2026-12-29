import { z } from "zod";

/** Amount in integer céntimos (PEN), never negative. */
export const centsSchema = z.number().int().nonnegative();

/** ISO 8601 with an offset or `Z`. */
export const timestampSchema = z.iso.datetime({ offset: true });

/** TicketYa ids that are not always UUIDs (tenant, store, register, user). */
export const idSchema = z.string().min(1).max(128);

/** Id and the name it had when the message was built. No length limit: TicketYa has none for people's names. */
export const namedRefSchema = z.object({ id: idSchema, name: z.string() });

/** Text for the user, in Spanish. Cut instead of refused: it can come from SUNAT or the provider. */
export const reasonSchema = z.string().transform((text) => text.slice(0, 1000));

/** Only the SUNAT documents a sale can ask for. */
export const documentTypeSchema = z.enum(["boleta", "factura"]);
export type DocumentType = z.infer<typeof documentTypeSchema>;
