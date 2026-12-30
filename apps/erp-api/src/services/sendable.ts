/**
 * What the sending to SUNAT must know of each kind of thing that goes there. Holding it, saving every
 * call before making it, the retries and the pause are the same for all: see `services/sunat-sending.ts`.
 */
import { schema, type Transaction } from "@ticketya/erp-db";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { FakeStore } from "../einvoicing/fake";
import type { EInvoicingProvider, Issue, Payload, Receipt, SendOutcome, StatusOutcome } from "../einvoicing/provider";
import {
  afterLookup,
  afterSend,
  type Decision,
  firstStep,
  needsNewFile,
  type Situation,
  type Step,
} from "../einvoicing/sending";
import type { SunatAccount } from "../einvoicing/sunat/provider";
import { systemBranches } from "../lib/branch-access";
import type { SystemWrite } from "../lib/write";
import type { Bindings } from "../types";
import { applyCreditNote } from "./credit-notes";
import { findRecovered } from "./recovered-documents";
import { readSalesDocument, type SavedDocument, toIssueRequest } from "./sales-documents";

/** The columns by which something waits in line, with the same meaning as in `sales_document`. */
export type QueuedTable = PgTable & Record<"id" | "tenantId" | "status" | "sendNextAt" | "sendTries", PgColumn>;

/** What all the answers have in common. */
export type AnyOutcome = { kind: string; issues?: Issue[]; receipt?: Receipt | null; accountProblem?: true };
/** The file could not be made, or the call broke. */
export type FailedCall = Extract<SendOutcome, { kind: "not_reported" | "unknown" }>;

/** `pausedBy`: what a pause names, the document that is sent or voided, or the guide. */
export type BaseFacts = { issuerRuc: string; pausedBy: { documentId: string } | { guideId: string } };

/** What the rules look at. */
export type Context<Provider, Facts> = {
  provider: Provider;
  facts: Facts;
  progress: Pick<Situation, "status" | "past" | "hashes" | "now">;
};

/** Where it is kept. */
export interface Kind {
  table: QueuedTable;
  /** Name of the table, for the history. */
  entity: string;
  /** Column of `sunat_file` and `sunat_attempt` that points to it. */
  owner: "documentId" | "voidId" | "guideId";
  /** Guides have a login of their own, so they pause apart. Column of `sunat_pause` with what paused it. */
  pausedBy: "documentId" | "guideId";
}

export interface Sendable<Provider, Facts extends BaseFacts, Outcome extends AnyOutcome> extends Kind {
  /** Null: this Worker, or this business, cannot send now. */
  connect(env: Bindings, account: SunatAccount | null, store: FakeStore): Provider | null;
  /** With its row already locked. */
  load(tx: Transaction, tenantId: string, id: string): Promise<Facts>;
  firstStep(on: Context<Provider, Facts>): Step;
  needsNewFile(on: Context<Provider, Facts>, signedWithCurrentAccount: boolean): boolean;
  /** Signs it, which calls nobody. Throws `InvalidRequestError`. */
  prepare(on: Context<Provider, Facts>, tx: Transaction): Promise<Payload>;
  send(on: Context<Provider, Facts>, payload: Payload): Promise<Outcome>;
  /** Asks what became of it, by its number or by the ticket in `progress.past`. */
  lookUp(on: Context<Provider, Facts>, payload: Payload | null): Promise<Outcome>;
  /** `status` must be one that its table allows. */
  decide(
    step: "send" | "lookup",
    outcome: Outcome | FailedCall,
    on: Context<Provider, Facts>,
  ): Omit<Decision, "status"> & { status: string };
  /**
   * What follows from its new status, in the same transaction and with its row locked. It can be called again
   * with the same status, so it must do things only once.
   */
  settled?(w: SystemWrite, on: Context<Provider, Facts>, status: string): Promise<void>;
  /**
   * For a kind with a login besides the one of `sunat_account`: whether the owner replaced it since the run
   * started. */
  loginChanged?(tx: Transaction, tenantId: string): Promise<boolean>;
}

export const SALES_DOCUMENT: Kind = {
  table: schema.salesDocument,
  entity: "sales_document",
  owner: "documentId",
  pausedBy: "documentId",
};

type On = Context<EInvoicingProvider, BaseFacts & { saved: SavedDocument; recovered: Situation["recovered"] }>;

const situationOf = ({ provider, facts, progress }: On): Situation => {
  const { series, total, issueDate, customerDocNumber } = facts.saved.document;
  const canLookUp = provider.canLookUp({ series });
  return {
    ...progress,
    canLookUp,
    total,
    issueDate,
    customerId: customerDocNumber,
    ...(facts.recovered && { recovered: facts.recovered }),
  };
};

/** Facturas, boletas and their credit notes. Their rules are in `einvoicing/sending.ts`. */
export function salesDocuments(
  connect: Sendable<EInvoicingProvider, On["facts"], SendOutcome | StatusOutcome>["connect"],
): Sendable<EInvoicingProvider, On["facts"], SendOutcome | StatusOutcome> {
  return {
    ...SALES_DOCUMENT,
    connect,
    async load(tx, tenantId, id) {
      const saved = await readSalesDocument(tx, tenantId, systemBranches(), id);
      const known = await findRecovered({ tx, tenantId }, saved.document);
      // TicketYa does not know the one of a credit note.
      const recovered = known && { knowsDate: known.issuedAt !== null };
      return { issuerRuc: saved.document.issuerRuc, pausedBy: { documentId: id }, saved, recovered };
    },
    firstStep: (on) => firstStep(situationOf(on)),
    needsNewFile: (on, signedWithCurrentAccount) => needsNewFile(situationOf(on), signedWithCurrentAccount),
    prepare: ({ provider, facts }) => provider.prepare(toIssueRequest(facts.saved)),
    send: ({ provider }, payload) => provider.issue(payload),
    lookUp: ({ provider, facts }) => {
      const { issuerRuc, type, series, number } = facts.saved.document;
      const kind = type === "factura" || type === "boleta" ? type : "credit_note";
      return provider.getStatus({ issuerRuc, type: kind, series, number });
    },
    decide: (step, outcome, on) =>
      step === "send" ? afterSend(outcome as SendOutcome, situationOf(on)) : afterLookup(outcome, situationOf(on)),
    async settled(w, { facts }, status) {
      if (status === "accepted") await applyCreditNote(w, facts.saved.document);
    },
  };
}
