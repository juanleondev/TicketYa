import { Buffer } from "node:buffer";
import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { and, asc, count, eq, inArray, isNull, lt, lte, notExists, or, sql } from "drizzle-orm";
import { createProvider } from "../einvoicing/create";
import type { FakeStore } from "../einvoicing/fake";
import {
  type DocumentRef,
  type EInvoicingProvider,
  InvalidRequestError,
  type Issue,
  type Payload,
  type SendOutcome,
  type StatusOutcome,
} from "../einvoicing/provider";
import {
  afterLookup,
  afterSend,
  type Decision,
  firstStep,
  IN_FLIGHT_MS,
  needsNewFile,
  nextTry,
  type PastAttempt,
  type Situation,
  WAITING_STATUSES,
  type WaitingStatus,
  winningSend,
} from "../einvoicing/sending";
import { recordAudit } from "../lib/audit";
import { type BranchAccess, lockBranchRow, systemBranches } from "../lib/branch-access";
import { describeError, fail } from "../lib/errors";
import type { SendJob } from "../lib/send-queue";
import { inTransaction, lockRow } from "../lib/transaction";
import type { Write } from "../lib/write";
import type { DocumentSending, SunatSending } from "../schemas/sunat-sending";
import type { Bindings } from "../types";
import { readSalesDocument, type SalesDocumentRow, toIssueRequest } from "./sales-documents";
import { openSunatAccount } from "./sunat-account";
import { recordAlerts } from "./sunat-alerts";

const { company, salesDocument, sunatAccount, sunatAnswer, sunatAttempt, sunatFake, sunatFile, sunatPause } = schema;
type Reader = Pick<Database, "select">;

const NOT_FOUND = "Comprobante no encontrado.";
/** Longer than any call. Once it passes, whoever held the document is gone, and what it sent had time to arrive. */
const LEASE_MS = IN_FLIGHT_MS;
/** How often it looks again at a business that cannot send: no certificate, or production still off. */
const NOT_READY_MS = 60 * 60_000;

export interface DispatchOptions {
  /** The queue delivers this message again: whoever took it before may have left it half done. */
  redelivered?: boolean;
  /** Only tests give these two. */
  provider?: EInvoicingProvider;
  now?: () => Date;
}

/**
 * Takes a document as far as it can go now: asks SUNAT, sends it, and saves each answer. Only one
 * worker holds a document at a time. Returns when to call it again, or null when nobody has to.
 */
export async function dispatchDocument(
  db: Database,
  env: Bindings,
  { tenantId, documentId }: SendJob,
  { redelivered = false, provider: given, now = () => new Date() }: DispatchOptions = {},
): Promise<Date | null> {
  const account = await openSunatAccount(db, env, tenantId);
  const provider = given ?? createProvider(env, account, fakeStore(db, tenantId));
  const run: Run = { db, tenantId, documentId, provider, account, now, redelivered };

  let wanted: "send" | "lookup" | null = null;
  let lease: Date | null = null;
  for (;;) {
    const taken: Taken = await take(run, wanted, lease);
    if ("retryAt" in taken) return taken.retryAt;
    const outcome = taken.outcome ?? (await call(taken));
    const saved = await settleSurely(run, taken, outcome);
    if ("retryAt" in saved) return saved.retryAt;
    wanted = saved.next;
    lease = taken.lease;
  }
}

type Run = {
  db: Database;
  tenantId: string;
  documentId: string;
  /** Null: this business cannot send now. */
  provider: EInvoicingProvider | null;
  account: { id: string; login: { ruc: string } } | null;
  now: () => Date;
  redelivered: boolean;
};
type Hold = {
  provider: EInvoicingProvider;
  step: "send" | "lookup";
  attemptId: string;
  ref: DocumentRef;
  situation: Situation;
  lease: Date;
  payload: Payload | null;
  /** Whose certificate signed the file. */
  signedBy: string | null;
  /** Known without calling: the file could not be made. */
  outcome?: SendOutcome;
};
type Taken = Hold | { retryAt: Date | null };

/** Holds the document and saves the attempt, before calling anyone. `lease`: the one this run already has. */
function take(run: Run, wanted: "send" | "lookup" | null, held: Date | null): Promise<Taken> {
  const { db, tenantId, documentId, provider, account } = run;
  return inTransaction(db, async (tx) => {
    const now = run.now();
    const row = await findDocument(tx, run);
    // Another database: a preview keeps its queue and gets a new copy of staging.
    if (!row) return { retryAt: null };
    const { sendNextAt } = row;
    let { status } = row;
    if (!sendNextAt || !isWaiting(status)) return { retryAt: null };
    if (held) {
      if (sendNextAt.getTime() !== held.getTime()) return { retryAt: null };
    } else if (sendNextAt > now) {
      // Someone else has it, or already left a message for then. Unless that one is this same message,
      // or the clocks of the database and the Worker differ a little.
      const mine = run.redelivered || sendNextAt.getTime() - now.getTime() < 60_000;
      return { retryAt: mine ? sendNextAt : null };
    }
    if (await isPaused(tx, tenantId)) return { retryAt: null };
    if (status === "sending" && !held) {
      // Its worker is gone, and nobody knows if it arrived.
      status = "unknown";
      await auditStatus(tx, run, row.status, status);
    }
    if (!provider || (account && account.login.ruc !== row.issuerRuc)) {
      // No message: the scheduled run or whoever saves the certificate looks at it again.
      await update(tx, row, { status, sendNextAt: new Date(now.getTime() + NOT_READY_MS) });
      return { retryAt: null };
    }
    if (account && account.id !== (await currentAccountId(tx, tenantId))) {
      // The owner has just replaced it: start again with the new one.
      await update(tx, row, { status, sendNextAt: now });
      return { retryAt: now };
    }

    const past = await pastAttempts(tx, row);
    const files = await tx
      .select()
      .from(sunatFile)
      .where(and(eq(sunatFile.tenantId, tenantId), eq(sunatFile.documentId, documentId)))
      .orderBy(asc(sunatFile.id));
    const { series, number, type, issuerRuc, total, issueDate } = row;
    const situation: Situation = {
      status,
      past,
      canLookUp: provider.canLookUp({ series }),
      hashes: files.map(({ hash }) => hash),
      total,
      issueDate,
      customerId: row.customerDocNumber,
      now,
    };
    const step = wanted ? { do: wanted } : firstStep(situation);
    if (step.do === "wait") {
      await update(tx, row, { status, sendNextAt: step.until });
      return { retryAt: step.until };
    }

    const lease = new Date(now.getTime() + LEASE_MS);
    let file = files.at(-1);
    let outcome: SendOutcome | undefined;
    if (step.do === "send" && (!file || needsNewFile(situation, file.accountId === (account?.id ?? null)))) {
      const made = await prepare(tx, provider, row);
      if ("issues" in made) {
        file = undefined;
        outcome = { kind: "not_reported", retryable: false, issues: made.issues };
      } else {
        [file] = await tx
          .insert(sunatFile)
          .values({ tenantId, documentId, accountId: account?.id, ...made })
          .returning();
        situation.hashes.push(made.hash);
      }
    }
    const [attempt] = await tx
      .insert(sunatAttempt)
      .values({ tenantId, documentId, kind: step.do, fileId: file?.id, createdAt: now })
      .returning();
    if (!attempt) throw new Error("The attempt was not inserted");
    await update(tx, row, { status: step.do === "send" ? "sending" : status, sendNextAt: lease });
    return {
      provider,
      step: step.do,
      attemptId: attempt.id,
      ref: { issuerRuc, type, series, number },
      situation,
      lease,
      payload: file ?? null,
      signedBy: file?.accountId ?? null,
      ...(outcome && { outcome }),
    };
  });
}

/** Signs it, which calls nobody. */
async function prepare(
  tx: Reader,
  provider: EInvoicingProvider,
  row: SalesDocumentRow,
): Promise<Payload | { issues: Issue[] }> {
  const saved = await readSalesDocument(tx, row.tenantId, systemBranches(), row.id);
  try {
    const { fileName, xml, hash } = await provider.prepare(toIssueRequest(saved));
    return { fileName, xml, hash };
  } catch (error) {
    if (!(error instanceof InvalidRequestError)) throw error;
    return { issues: error.issues.map(({ path }) => ({ code: "INVALID_DATA", message: `Dato inválido: ${path}` })) };
  }
}

/** Whatever breaks here, it may have arrived. */
async function call({ provider, step, ref, payload }: Hold): Promise<SendOutcome | StatusOutcome> {
  try {
    if (step === "lookup") return await provider.getStatus(ref);
    if (!payload) throw new Error("There is no file to send");
    return await provider.issue(payload);
  } catch (error) {
    // Only its name: the message could carry data of the document.
    console.error(`The call to SUNAT broke: ${error instanceof Error ? error.name : "unknown error"}`);
    return { kind: "unknown", issues: [{ code: "BROKEN_CALL", message: "No se pudo completar la llamada a SUNAT" }] };
  }
}

/** The answer may be the only copy of SUNAT's receipt, so a database that fails for a moment must not lose it. */
async function settleSurely(run: Run, hold: Hold, outcome: SendOutcome | StatusOutcome) {
  for (const seconds of [1, 5, 15]) {
    try {
      return await settle(run, hold, outcome);
    } catch (error) {
      console.error(`An answer of SUNAT was not saved, trying again: ${describeError(error)}`);
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    }
  }
  return settle(run, hold, outcome);
}

/** Saves the answer and what follows from it. */
function settle(
  run: Run,
  { step, attemptId, situation, lease, signedBy }: Hold,
  outcome: SendOutcome | StatusOutcome,
): Promise<{ next: "send" | "lookup" } | { retryAt: Date | null }> {
  const { db, tenantId } = run;
  return inTransaction(db, async (tx) => {
    const now = run.now();
    const blamesAccount = outcome.kind === "account_blocked" || (outcome.kind === "rejected" && outcome.accountProblem);
    // Waits for whoever is replacing the account. Before the document, in the same order as they do.
    if (blamesAccount) {
      await tx.select({ id: company.id }).from(company).where(eq(company.tenantId, tenantId)).for("no key update");
    }
    const row = await lockDocument(tx, run);
    const { receipt, ...detail } = { receipt: null, ...outcome };
    const [answer] = await tx
      .insert(sunatAnswer)
      .values({
        tenantId,
        attemptId,
        outcome: outcome.kind,
        detail,
        ...(receipt && { receiptName: receipt.fileName, receipt: Buffer.from(receipt.zip) }),
      })
      .onConflictDoNothing()
      .returning({ id: sunatAnswer.id });
    // It was saved, and only the confirmation got lost.
    if (!answer && row.sendNextAt?.getTime() !== lease.getTime()) return { retryAt: row.sendNextAt };
    // It took longer than its lease and someone else has the document now. The answer stays, as proof.
    if (row.sendNextAt?.getTime() !== lease.getTime()) return { retryAt: null };

    const decision: Decision =
      step === "send" ? afterSend(outcome as SendOutcome, situation) : afterLookup(outcome, situation);
    const { status } = decision;
    let { next } = decision;
    if (decision.pause && "issues" in outcome) {
      // A rejection is about the certificate of the file; the rest, about the login of the call.
      const guilty = outcome.kind === "rejected" ? signedBy : run.account?.id;
      // Without one, it is the fake.
      if (!guilty || guilty === (await currentAccountId(tx, tenantId))) await pause(tx, run, outcome.issues);
      // The owner already replaced it.
      else if (isWaiting(status)) next = "later";
    }
    if (situation.status !== status) await auditStatus(tx, run, situation.status, status, attemptId);
    if (next === "send" || next === "lookup") {
      await update(tx, row, { status });
      return { next };
    }

    const retryAt = next === "later" ? nextTry(now, row.sendTries) : null;
    await update(tx, row, {
      status,
      // One that is paused waits for a person, but it must still be found when the sending resumes.
      sendNextAt: retryAt ?? (isWaiting(status) ? now : null),
      sendTries: retryAt ? row.sendTries + 1 : 0,
    });
    if (status !== "accepted") await recordAlerts(tx, now, run);
    return { retryAt };
  });
}

const auditStatus = (
  tx: Transaction,
  { tenantId, documentId }: Pick<Run, "tenantId" | "documentId">,
  before: string,
  after: string,
  attemptId?: string,
) =>
  recordAudit(
    tx,
    { tenantId, userId: null },
    {
      action: "sales_document.sent",
      entity: "sales_document",
      entityId: documentId,
      before: { status: before },
      after: { status: after, attemptId },
    },
  );

async function currentAccountId(tx: Reader, tenantId: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: sunatAccount.id })
    .from(sunatAccount)
    .where(and(eq(sunatAccount.tenantId, tenantId), isNull(sunatAccount.deletedAt)));
  return row?.id ?? null;
}

async function pause(tx: Transaction, { tenantId, documentId }: Run, issues: Issue[]): Promise<void> {
  const [row] = await tx.insert(sunatPause).values({ tenantId, documentId, issues }).onConflictDoNothing().returning();
  // Only the first one: the rest were already on their way.
  if (!row) return;
  const entry = { action: "sunat_pause.created", entity: "sunat_pause", entityId: row.id, after: row };
  await recordAudit(tx, { tenantId, userId: null }, entry);
}

const isWaiting = (status: string): status is WaitingStatus => WAITING_STATUSES.includes(status as WaitingStatus);

const lockDocument = (tx: Transaction, { tenantId, documentId }: Pick<Run, "tenantId" | "documentId">) =>
  lockRow(tx, salesDocument, tenantId, documentId, NOT_FOUND);

async function findDocument(tx: Transaction, run: Pick<Run, "tenantId" | "documentId">) {
  const mine = and(eq(salesDocument.tenantId, run.tenantId), eq(salesDocument.id, run.documentId));
  const [row] = await tx.select().from(salesDocument).where(mine).for("no key update");
  return row;
}

async function update(
  tx: Transaction,
  { tenantId, id }: SalesDocumentRow,
  values: Partial<Pick<SalesDocumentRow, "status" | "sendNextAt" | "sendTries">>,
): Promise<void> {
  await tx
    .update(salesDocument)
    .set(values)
    .where(and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.id, id)));
}

const attemptsOf = (db: Reader, tenantId: string, documentId: string) =>
  db
    .select({
      id: sunatAttempt.id,
      kind: sunatAttempt.kind,
      fileId: sunatAttempt.fileId,
      at: sunatAttempt.createdAt,
      outcome: sunatAnswer.outcome,
      detail: sunatAnswer.detail,
      answeredAt: sunatAnswer.createdAt,
      receiptName: sunatAnswer.receiptName,
    })
    .from(sunatAttempt)
    .leftJoin(
      sunatAnswer,
      and(eq(sunatAnswer.tenantId, sunatAttempt.tenantId), eq(sunatAnswer.attemptId, sunatAttempt.id)),
    )
    .where(and(eq(sunatAttempt.tenantId, tenantId), eq(sunatAttempt.documentId, documentId)))
    .orderBy(asc(sunatAttempt.id));

type Detail = Partial<Pick<PastAttempt, "retryable" | "invalid">> & { issues?: Issue[]; observations?: Issue[] };

const pastAttempts = async (tx: Reader, { tenantId, id }: SalesDocumentRow) =>
  toPast(await attemptsOf(tx, tenantId, id));

function toPast(attempts: Awaited<ReturnType<typeof attemptsOf>>): PastAttempt[] {
  return attempts.map(({ kind, at, outcome, detail }) => {
    const { retryable, invalid } = (detail ?? {}) as Detail;
    return {
      kind,
      at,
      outcome: outcome as PastAttempt["outcome"],
      ...(retryable !== undefined && { retryable }),
      ...(invalid !== undefined && { invalid }),
    };
  });
}

async function currentPause(db: Reader, tenantId: string) {
  const [row] = await db
    .select()
    .from(sunatPause)
    .where(and(eq(sunatPause.tenantId, tenantId), isNull(sunatPause.resumedAt)));
  return row;
}
const isPaused = async (db: Reader, tenantId: string) => (await currentPause(db, tenantId)) !== undefined;

/** Whether anything leaves for SUNAT now. */
export async function sendingState(db: Database, env: Bindings, tenantId: string) {
  if (await isPaused(db, tenantId)) return "paused";
  // Opening the account takes about 1 ms, and tells when its secrets no longer open.
  const provider = createProvider(env, await openSunatAccount(db, env, tenantId), fakeStore(db, tenantId));
  return provider ? "on" : "not_ready";
}

/** Documents whose message got lost, or that waited for something. For the scheduled run. */
export function findOverdue(db: Database, now = new Date(), limit = 1000): Promise<SendJob[]> {
  const paused = db
    .select({ id: sunatPause.id })
    .from(sunatPause)
    .where(and(eq(sunatPause.tenantId, salesDocument.tenantId), isNull(sunatPause.resumedAt)));
  // One of each business in turn: a business that cannot send must not leave the others out.
  const turn = sql`row_number() over (partition by ${salesDocument.tenantId} order by ${salesDocument.sendNextAt})`;
  return db
    .select({ tenantId: salesDocument.tenantId, documentId: salesDocument.id })
    .from(salesDocument)
    .where(
      and(
        // The others have a message on its way.
        lt(salesDocument.sendNextAt, new Date(now.getTime() - 2 * 60_000)),
        inArray(salesDocument.status, [...WAITING_STATUSES]),
        notExists(paused),
      ),
    )
    .orderBy(turn, asc(salesDocument.sendNextAt))
    .limit(limit);
}

/** Everything of the business that waits, to try it now. One being sent right now is left alone. */
export async function wakeDocuments({ tx, tenantId }: Pick<Write, "tx" | "tenantId">): Promise<SendJob[]> {
  const now = new Date();
  // Its worker is gone.
  const abandoned = and(eq(salesDocument.status, "sending"), lte(salesDocument.sendNextAt, now));
  const rows = await tx
    .update(salesDocument)
    .set({ sendNextAt: now, sendTries: 0 })
    .where(
      and(
        eq(salesDocument.tenantId, tenantId),
        or(inArray(salesDocument.status, ["pending", "processing", "unknown"]), abandoned),
      ),
    )
    .returning({ documentId: salesDocument.id });
  return rows.map(({ documentId }) => ({ tenantId, documentId }));
}

export async function getSending(db: Database, tenantId: string): Promise<SunatSending> {
  const current = await currentPause(db, tenantId);
  const rows = await db
    .select({ status: salesDocument.status, documents: count() })
    .from(salesDocument)
    .where(and(eq(salesDocument.tenantId, tenantId), inArray(salesDocument.status, [...schema.UNRESOLVED_STATUSES])))
    .groupBy(salesDocument.status);
  return {
    pause: current ? { since: current.createdAt.toISOString(), issues: current.issues } : null,
    unresolved: Object.fromEntries(rows.map(({ status, documents }) => [status, documents])),
  };
}

/** After fixing what paused it. */
export async function resumeSending(w: Write): Promise<SendJob[]> {
  const { tx, tenantId, userId } = w;
  const [row] = await tx
    .update(sunatPause)
    .set({ resumedAt: new Date(), resumedBy: userId })
    .where(and(eq(sunatPause.tenantId, tenantId), isNull(sunatPause.resumedAt)))
    .returning();
  if (!row) fail(409, "El envío a SUNAT no está en pausa.");
  await w.audit({ action: "sunat_pause.resumed", entity: "sunat_pause", entityId: row.id, after: row });
  return wakeDocuments(w);
}

export async function getDocumentSending(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  documentId: string,
): Promise<DocumentSending> {
  const [row] = await db
    .select()
    .from(salesDocument)
    .where(
      and(
        eq(salesDocument.tenantId, tenantId),
        eq(salesDocument.id, documentId),
        branches.where(salesDocument.branchId),
      ),
    );
  if (!row) fail(404, NOT_FOUND);
  const attempts = await attemptsOf(db, tenantId, documentId);
  const fileId = attempts[winningSend(toPast(attempts))]?.fileId;
  const [file] = fileId
    ? await db
        .select({ hash: sunatFile.hash })
        .from(sunatFile)
        .where(and(eq(sunatFile.tenantId, tenantId), eq(sunatFile.id, fileId)))
    : [];
  const paused = await isPaused(db, tenantId);
  return {
    status: row.status,
    nextTryAt: paused ? null : (row.sendNextAt?.toISOString() ?? null),
    paused,
    hash: file?.hash ?? null,
    attempts: attempts.map(({ id, kind, at, outcome, detail, answeredAt, receiptName }) => {
      const { issues, observations } = (detail ?? {}) as Detail;
      return {
        id,
        kind,
        at: at.toISOString(),
        outcome,
        answeredAt: answeredAt?.toISOString() ?? null,
        issues: issues ?? observations ?? [],
        hasReceipt: receiptName !== null,
      };
    }),
  };
}

/** A person asks to try now, also after fixing what SUNAT did not take (`needs_fix`). The number is the same. */
export async function retryDocument(w: Write, documentId: string): Promise<SendJob> {
  const { tx, tenantId, audit } = w;
  const row = await lockBranchRow(w, salesDocument, documentId, NOT_FOUND);
  if (await isPaused(tx, tenantId)) fail(409, "El envío a SUNAT está en pausa. El dueño debe reanudarlo.");
  const now = new Date();
  if (row.status === "sending" && row.sendNextAt && row.sendNextAt > now) {
    fail(409, "Este comprobante se está enviando ahora.");
  }
  if (row.status !== "needs_fix" && !isWaiting(row.status)) fail(409, "Este comprobante no se puede enviar otra vez.");
  const status = row.status === "needs_fix" ? "pending" : row.status;
  await update(tx, row, { status, sendNextAt: now, sendTries: 0 });
  await audit({
    action: "sales_document.retried",
    entity: "sales_document",
    entityId: documentId,
    before: { status: row.status },
    after: { status },
  });
  return { tenantId, documentId };
}

/** What the fake remembers, in Postgres because it must outlive the request. */
export function fakeStore(db: Database, tenantId: string): FakeStore {
  return {
    update: (key, change) =>
      inTransaction(db, async (tx) => {
        const mine = and(eq(sunatFake.tenantId, tenantId), eq(sunatFake.key, key));
        await tx.insert(sunatFake).values({ tenantId, key }).onConflictDoNothing();
        const [row] = await tx.select().from(sunatFake).where(mine).for("update");
        const before = row?.value ?? undefined;
        const after = change(before);
        if (after !== undefined) await tx.update(sunatFake).set({ value: after }).where(mine);
        return before;
      }),
  };
}
