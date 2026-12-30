import { type DocumentStatusV1, MAX_STATUSES, type Message, parseMessage } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/db";
import type { PosDocumentsResponse, SaleDocument, SaleNotesQuery } from "@ticketya/shared";
import { and, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import { filterOnly } from "../lib/sql";

const { saleDocument, saleNote } = schema;

/**
 * Saves what the ERP says of the documents of some sales. They can come repeated and in any order: only a higher
 * revision replaces what is saved. Answers the ids of the messages that need not come again. Those that this code cannot
 * read, or of a sale it does not have, are left out: the ERP keeps them and tries again.
 */
export async function saveDocumentStatuses(db: Database, tenantId: string, messages: unknown[]): Promise<string[]> {
  if (messages.length > MAX_STATUSES) throw new Error(`More than ${MAX_STATUSES} statuses in one call`);
  const statuses = messages.flatMap((message) => read(message, tenantId) ?? []);
  if (statuses.length === 0) return [];
  const notes = await db
    .select({ id: saleNote.id })
    .from(saleNote)
    .where(
      and(
        filterOnly(saleNote.tenantId, tenantId),
        inArray(
          saleNote.id,
          statuses.map(({ data }) => data.saleNoteId),
        ),
      ),
    );
  const known = new Set(notes.map(({ id }) => id));
  const saved = statuses.filter(({ data }) => known.has(data.saleNoteId));
  if (saved.length < messages.length) {
    console.error("Some document statuses of the ERP were not saved", {
      tenantId,
      count: messages.length - saved.length,
    });
  }
  const [first, ...rest] = saved.map(({ data }) =>
    db
      .insert(saleDocument)
      .values({
        saleNoteId: data.saleNoteId,
        tenantId,
        revision: data.revision,
        state: data.document?.state ?? null,
        status: data,
      })
      .onConflictDoUpdate({
        target: saleDocument.saleNoteId,
        set: {
          revision: sql`excluded.revision`,
          state: sql`excluded.state`,
          status: sql`excluded.status`,
          updatedAt: new Date(),
        },
        setWhere: sql`excluded.revision > ${saleDocument.revision}`,
      }),
  );
  if (first) await db.batch([first, ...rest]);
  return saved.map(({ id }) => id);
}

function read(input: unknown, tenantId: string): Message<"document.status"> | null {
  try {
    const message = parseMessage(input);
    if (message.type !== "document.status") throw new Error(`Not a document status: ${message.type}`);
    if (message.tenantId !== tenantId) throw new Error("It is of another business");
    return message;
  } catch (error) {
    // Without the values: they can be personal data, and errors of the contract never have them.
    console.error("The ERP sent a document status that cannot be read", {
      tenantId,
      error: error instanceof Error ? error.message : "unknown",
    });
    return null;
  }
}

/** The last news of the document of these sales, by sale note. One that is not there has none yet. */
export async function documentStatuses(
  db: Database,
  tenantId: string,
  saleNoteIds: string[],
): Promise<Map<string, DocumentStatusV1>> {
  const found = new Map<string, DocumentStatusV1>();
  // D1 accepts 100 parameters per statement.
  for (let start = 0; start < saleNoteIds.length; start += 90) {
    const rows = await db
      .select({ saleNoteId: saleDocument.saleNoteId, status: saleDocument.status })
      .from(saleDocument)
      .where(
        and(
          filterOnly(saleDocument.tenantId, tenantId),
          inArray(saleDocument.saleNoteId, saleNoteIds.slice(start, start + 90)),
        ),
      );
    for (const { saleNoteId, status } of rows) found.set(saleNoteId, status as DocumentStatusV1);
  }
  return found;
}

/** What the panel and the register show of a status. Null when the sale has no document. */
export function toSaleDocument(status: DocumentStatusV1 | undefined): SaleDocument | null {
  if (!status?.document) return null;
  const { type, series, number, state, reason } = status.document;
  return {
    ...{ type, series, number, state },
    // The one of a pending void apart: the document may have its own, which is not to be solved any more.
    reason: reason ?? (status.void?.state === "rejected" ? status.void.reason : null),
    void: status.void?.state ?? null,
    voidReason: status.void?.state === "pending" ? status.void.reason : null,
    creditNotes: status.creditNotes.flatMap((note) =>
      note.state !== "rejected" && note.series !== null && note.number !== null
        ? [{ series: note.series, number: note.number, amount: note.amount, state: note.state }]
        : [],
    ),
  };
}

/** The documents of the sales of one register, for its history. */
export async function registerDocuments(
  db: Database,
  { tenantId, registerId, saleNoteIds }: { tenantId: string; registerId: string; saleNoteIds: string[] },
): Promise<PosDocumentsResponse> {
  const notes: { id: string; status: "issued" | "voided" }[] = [];
  // D1 accepts 100 parameters per statement.
  for (let start = 0; start < saleNoteIds.length; start += 90) {
    const ids = saleNoteIds.slice(start, start + 90);
    const rows = await db
      .select({ id: saleNote.id, status: saleNote.status })
      .from(saleNote)
      .where(
        and(filterOnly(saleNote.tenantId, tenantId), eq(saleNote.registerId, registerId), inArray(saleNote.id, ids)),
      );
    notes.push(...rows);
  }
  const statuses = await documentStatuses(
    db,
    tenantId,
    notes.map(({ id }) => id),
  );
  return {
    documents: notes.map(({ id, status }) => ({
      saleNoteId: id,
      voided: status === "voided",
      document: toSaleDocument(statuses.get(id)),
    })),
  };
}

const FILTERS: Record<NonNullable<SaleNotesQuery["document"]>, SaleDocument["state"][]> = {
  pending: ["pending"],
  accepted: ["accepted"],
  review: ["in_review", "rejected"],
  voided: ["voided", "cancelled"],
};

/** Sale notes whose document is in one of the states of a filter. `pending` has those asked for that the ERP does not have yet. */
export function hasDocument(tenantId: string, filter: keyof typeof FILTERS): SQL {
  const exists = (state: SQL) =>
    sql`exists (select 1 from ${saleDocument} where ${and(
      eq(saleDocument.saleNoteId, saleNote.id),
      filterOnly(saleDocument.tenantId, tenantId),
      state,
    )})`;
  const inState = exists(inArray(saleDocument.state, FILTERS[filter]));
  if (filter !== "pending") return inState;
  const asked = and(isNotNull(saleNote.requestedDocument), eq(saleNote.status, "issued"));
  return sql`(${inState} or (${asked} and not ${exists(isNotNull(saleDocument.state))}))`;
}
