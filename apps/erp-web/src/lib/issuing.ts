import type { IssueSalesDocumentRequest, IssueSalesDocumentResponse } from "@ticketya/erp-api/schemas/sales-documents";
import type { Session } from "@ticketya/erp-api/session";
import { z } from "zod";
import { type Api, parseResponse, provesNotSaved } from "./api";

/** A document that was sent to be issued. The same one, with its key, can be sent again without issuing two. */
const sentSchema = z.object({
  key: z.string(),
  /** Exactly what was sent: with anything else, the API would refuse the key. */
  json: z.custom<IssueSalesDocumentRequest>((value) => typeof value === "object" && value !== null),
  /** To recognize it later. Without the customer: it stays in the browser. */
  summary: z.object({
    type: z.enum(["factura", "boleta"]),
    total: z.string(),
    currency: z.enum(["PEN", "USD"]),
    branchName: z.string(),
    sentAt: z.string(),
  }),
  /** Id of the closed document it takes the place of. */
  replaces: z.string().optional(),
});
export type SentDocument = z.infer<typeof sentSchema>;

const prefix = ({ tenantId, user }: Session) => `erp.issuing.${tenantId}.${user.id}.`;

const closedSchema = z.array(z.object({ id: z.string(), name: z.string() }));
/** One that was closed by hand, whose sale may need another. */
export type ClosedDocument = z.infer<typeof closedSchema>[number];
const closedKey = ({ tenantId, user }: Session) => `erp.closed.${tenantId}.${user.id}`;

/** Kept in the browser: after a reload, nothing else would say that those sales have no document. */
export function readClosed(session: Session): ClosedDocument[] | null {
  try {
    const saved = closedSchema.safeParse(JSON.parse(localStorage.getItem(closedKey(session)) ?? "[]"));
    return saved.success ? saved.data : [];
  } catch {
    return null;
  }
}

export function saveClosed(session: Session, closed: ClosedDocument[]): void {
  try {
    if (closed.length > 0) localStorage.setItem(closedKey(session), JSON.stringify(closed));
    else localStorage.removeItem(closedKey(session));
  } catch {
    // It is still known until the page is closed.
  }
}

/** Before sending it, so that closing the page or losing the answer never hides that it may exist. False: it could not. */
export function rememberSent(session: Session, sent: SentDocument): boolean {
  try {
    localStorage.setItem(prefix(session) + sent.key, JSON.stringify(sent));
    return true;
  } catch {
    // A browser that blocks site data. It is still known until the page is closed.
    return false;
  }
}

/** False once any tab learned what happened to it, or gave it up. */
export function isRemembered(session: Session, key: string): boolean {
  try {
    return localStorage.getItem(prefix(session) + key) !== null;
  } catch {
    return true;
  }
}

export function forgetSent(session: Session, key: string): void {
  try {
    localStorage.removeItem(prefix(session) + key);
  } catch {
    // Nothing was saved.
  }
}

/** One that was sent, by this tab or another one, and whose answer never arrived. */
export function readUnconfirmed(session: Session): SentDocument | null {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? "");
    for (const key of keys.filter((key) => key.startsWith(prefix(session))).sort()) {
      const sent = sentSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? "null"));
      if (sent.success) return sent.data;
    }
  } catch {
    // Nothing that can be read.
  }
  return null;
}

export type Outcome =
  | { status: "issued"; answer: IssueSalesDocumentResponse }
  /** It was not issued, now or before: the data can be corrected and sent again as another one. */
  | { status: "refused"; error: unknown }
  /** It may have been issued. Only the same request, sent again, can tell. */
  | { status: "unknown"; error: unknown };

/** `again`: an earlier try got no answer, so an error now says nothing about that one unless the API does. */
export async function sendDocument(api: Api, { key, json }: SentDocument, again: boolean): Promise<Outcome> {
  let notSaved = false;
  try {
    const response = await api["sales-documents"].$post(
      { json },
      { headers: { "Idempotency-Key": key }, init: { signal: AbortSignal.timeout(30_000) } },
    );
    notSaved = provesNotSaved(response, again);
    return { status: "issued", answer: await parseResponse(response) };
  } catch (error) {
    return { status: notSaved ? "refused" : "unknown", error };
  }
}
