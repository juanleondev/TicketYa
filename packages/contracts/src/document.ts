/** Status of a sale's SUNAT document, from the ERP to TicketYa. */
import { z } from "zod";
import { centsSchema, documentTypeSchema, reasonSchema, timestampSchema } from "./fields";

/**
 * - `pending`: being issued, or waiting for SUNAT's answer.
 * - `in_review`: the sale stands but its document does not: it could not be issued, has something
 *   to correct, missed SUNAT's deadline, or was closed or voided on its own. Someone has to fix it
 *   in the ERP.
 * - `accepted` / `rejected`: SUNAT's answer (accepted with observations counts as accepted).
 * - `voided`: SUNAT accepted its void.
 * - `cancelled`: the sale is void and SUNAT never got the document nor will, also when it was
 *   `in_review` before.
 */
export const documentStateSchema = z.enum(["pending", "in_review", "accepted", "rejected", "voided", "cancelled"]);
export type DocumentState = z.infer<typeof documentStateSchema>;

/**
 * Path of the PDF in the ERP, served only through the named `WorkerEntrypoint`,
 * never as a public route. TicketYa checks who asks and reads the file through
 * the service binding, so no public URL exists.
 */
const pdfPathSchema = z
  .string()
  .max(300)
  .regex(/^(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/, "Must be a path, not a link");

const numberFields = {
  /** SUNAT series, e.g. `F001`. Null until the document gets its number. */
  series: z
    .string()
    .regex(/^[A-Z0-9]{4}$/)
    .nullable(),
  number: z.number().int().positive().nullable(),
  pdfPath: pdfPathSchema.nullable(),
};

export const creditNoteStatusSchema = z.object({
  id: z.uuid(),
  ...numberFields,
  state: z.enum(["pending", "accepted", "rejected"]),
  /** What it takes off the document, in céntimos. */
  amount: centsSchema,
});

export const voidStatusSchema = z.object({
  /** Id of the `sale_note.voided` message this answers; null when it was started in the ERP. */
  requestId: z.uuid().nullable(),
  /** `accepted` is the only state in which the sale is void. After `rejected` it stays valid in both products. */
  state: z.enum(["pending", "accepted", "rejected"]),
  /** Why it was rejected, or what a pending one waits for, in Spanish: the user reads it. */
  reason: reasonSchema.nullable(),
});

/**
 * `document.status` v1: the whole current state, not a change, so a lost or
 * repeated message does no harm. Apply it only when `revision` is higher than
 * the last one applied to the sale: messages can arrive in any order.
 */
export const documentStatusV1Schema = z
  .object({
    saleNoteId: z.uuid(),
    /**
     * Grows with every change of anything below, per sale. It never goes back,
     * not even after restoring the ERP's database: TicketYa would ignore the news.
     */
    revision: z.number().int().positive(),
    /**
     * The live document. Null when the sale has none, e.g. it was voided and
     * never asked for one. Its id changes when a new document replaces a rejected one.
     */
    document: z
      .object({
        /** While it has no number, it only tells one document from another: the ERP has none with that id. */
        id: z.uuid(),
        type: documentTypeSchema,
        ...numberFields,
        state: documentStateSchema,
        /** With IGV, in céntimos. */
        total: centsSchema,
        /** Why it was rejected or is in review, in Spanish: the user reads it. */
        reason: reasonSchema.nullable(),
        /** Text of the QR code of the printed document. */
        qrText: z.string().max(500).nullable(),
        issuedAt: timestampSchema.nullable(),
      })
      .nullable(),
    /**
     * Void of the whole sale, by voiding the document or with a credit note for
     * its full amount. Null when nobody asked for one. A partial credit note
     * appears only in `creditNotes` and does not void the sale.
     */
    void: voidStatusSchema.nullable(),
    creditNotes: z.array(creditNoteStatusSchema).max(100),
  })
  .superRefine((status, ctx) => {
    const issue = (path: string[], message: string) => ctx.addIssue({ code: "custom", path, message });
    if (status.void?.state === "rejected" && !status.void.reason) {
      issue(["void", "reason"], "Required when the void is rejected");
    }

    const checkNumber = (item: { series: string | null; number: number | null; state: string }, path: string[]) => {
      if ((item.series === null) !== (item.number === null)) {
        issue([...path, "number"], "Series and number go together");
      }
      if (["accepted", "rejected", "voided"].includes(item.state) && item.number === null) {
        issue([...path, "number"], `Required when ${item.state}`);
      }
    };
    for (const [index, note] of status.creditNotes.entries()) checkNumber(note, ["creditNotes", String(index)]);

    const { document } = status;
    if (!document) return;
    const isVoid = status.void?.state === "accepted";
    checkNumber(document, ["document"]);
    if (["rejected", "in_review"].includes(document.state) && !document.reason) {
      issue(["document", "reason"], `Required when ${document.state}`);
    }
    if (["voided", "cancelled"].includes(document.state) && !isVoid) {
      issue(["void"], `Must be accepted when the document is ${document.state}`);
    }
    // Otherwise the sale would be void in TicketYa with its document valid at SUNAT, now or soon.
    if (isVoid && ["pending", "in_review"].includes(document.state)) {
      issue(["void"], `Cannot be accepted while the document is ${document.state}`);
    }
    const credited = status.creditNotes.reduce((sum, note) => sum + (note.state === "accepted" ? note.amount : 0), 0);
    if (isVoid && document.state === "accepted" && credited < document.total) {
      issue(["creditNotes"], "Accepted credit notes must cover the document when the sale is void");
    }
  });
export type DocumentStatusV1 = z.infer<typeof documentStatusV1Schema>;
