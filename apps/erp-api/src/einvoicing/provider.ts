/**
 * What the ERP asks of whoever takes documents to SUNAT. Nothing outside the adapters knows SUNAT's
 * codes, XML or URLs. The states and the rules that use these answers are in docs/erp/einvoicing.md.
 */
import type { z } from "zod";
import type { IssueRequestInput, VoidRequestInput } from "./request";

export type DocumentRef = {
  issuerRuc: string;
  type: "factura" | "boleta" | "credit_note";
  series: string;
  number: number;
};

/** A signed file, ready to send. Store it **before** sending: a resend must use this same one. */
export type Payload = {
  /** Without extension. It carries the RUC, the type and the number. */
  fileName: string;
  xml: string;
  /** Digest of the signature, printed on the document. It proves that what SUNAT holds is this file. */
  hash: string;
};

export type Issue = { code: string; message: string };

/** What SUNAT holds under a number, to prove it is ours. Null: SUNAT does not say it. */
export type Registered = {
  total: string | null;
  customerId: string | null;
  issueDate: string | null;
  hash: string | null;
};

/** SUNAT's signed answer (CDR), as it came. It must be kept. */
export type Receipt = { fileName: string; zip: Uint8Array };

/** Signed answers that settle nothing, or that we could not read. Keep them as well. */
type Kept = { receipt?: Receipt };

/**
 * `accountProblem` comes with an answer about one document whose cause is the company or its certificate:
 * it stands, but the next ones would fail too. Stop sending for the company, as with `account_blocked`.
 */
export type SendOutcome =
  | { kind: "accepted"; registered: Registered; observations: Issue[]; receipt: Receipt | null }
  /** SUNAT has it and has not answered yet. */
  | ({ kind: "processing" } & Kept)
  /** SUNAT said no and the number is used up. */
  | { kind: "rejected"; issues: Issue[]; receipt: Receipt | null; accountProblem?: true }
  /** SUNAT does not have it. The same number can be sent again. */
  | ({ kind: "not_reported"; retryable: boolean; issues: Issue[] } & Kept)
  /** Login, permissions or certificate: every other document would fail too. */
  | ({ kind: "account_blocked"; issues: Issue[] } & Kept)
  /**
   * SUNAT has a document under this number: this file, if it was sent before, or another one.
   * `invalid`: and it counts as rejected or voided.
   */
  | ({ kind: "already_registered"; invalid: boolean; issues: Issue[] } & Kept)
  /** It may have arrived: ask before sending again. */
  | ({ kind: "unknown"; issues: Issue[] } & Kept);

export type StatusOutcome = SendOutcome | { kind: "not_found" } | { kind: "voided" };

export type VoidOutcome =
  | { kind: "voided"; receipt: Receipt | null }
  | { kind: "processing"; ticket?: string }
  /** The document cannot be voided. */
  | { kind: "refused"; issues: Issue[]; receipt: Receipt | null }
  /** Nothing was voided. Unless `retryable`, the notice must be corrected first. */
  | { kind: "not_reported"; retryable: boolean; issues: Issue[]; receipt: Receipt | null; accountProblem?: true }
  | { kind: "account_blocked"; issues: Issue[] }
  /**
   * `document`: SUNAT already has a void of one of the documents. `notice`: it has a notice with this
   * number, which is this one only if it was sent before. It says nothing about the documents.
   */
  | ({ kind: "already_registered"; what: "document" | "notice"; issues: Issue[] } & Kept)
  /** SUNAT does not show the document as voided, at least not yet. */
  | { kind: "not_found" }
  | ({ kind: "unknown"; issues: Issue[] } & Kept);

export interface EInvoicingProvider {
  /** How boletas reach SUNAT decides their deadline: 5 days one by one, 7 in a summary. */
  readonly boletaChannel: "individual" | "daily_summary";
  /** Builds and signs, without calling anyone. Throws `InvalidRequestError`. */
  prepare(request: IssueRequestInput): Promise<Payload>;
  issue(payload: Payload): Promise<SendOutcome>;
  /** False for boletas and their credit notes: SUNAT only lets us look up series that start with F. */
  canLookUp(ref: Pick<DocumentRef, "series">): boolean;
  /** Always `unknown` when it cannot be looked up. */
  getStatus(ref: DocumentRef): Promise<StatusOutcome>;
  /** Builds and signs the notice that voids documents of one day. Throws `InvalidRequestError`. */
  prepareVoid(request: VoidRequestInput): Promise<Payload>;
  void(payload: Payload): Promise<VoidOutcome>;
  /** `ref` is any document of the notice. Without the ticket, it asks for the document itself. */
  getVoidStatus(ref: DocumentRef, ticket?: string): Promise<VoidOutcome>;
}

/** The data of a document or a void is wrong. Nothing was sent. */
export class InvalidRequestError extends Error {
  override name = "InvalidRequestError";
  constructor(readonly issues: { path: string; message: string }[]) {
    super(`Invalid request: ${issues.map(({ path, message }) => `${path}: ${message}`).join("; ")}`);
  }
}

/** Checks a request. Throws `InvalidRequestError`. */
export function parseRequest<T extends z.ZodType>(schema: T, input: z.input<T>): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new InvalidRequestError(result.error.issues.map(({ path, message }) => ({ path: path.join("."), message })));
}
