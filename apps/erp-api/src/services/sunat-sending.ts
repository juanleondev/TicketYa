import { Buffer } from "node:buffer";
import { type Database, newId, schema, type Transaction } from "@ticketya/erp-db";
import { and, asc, count, eq, inArray, isNotNull, isNull, lt, lte, notExists, or, sql } from "drizzle-orm";
import { createGuideProvider, createProvider } from "../einvoicing/create";
import type { FakeStore } from "../einvoicing/fake";
import type { GuideProvider } from "../einvoicing/guide";
import { lastGuideDay, withTickets } from "../einvoicing/guiding";
import { type EInvoicingProvider, InvalidRequestError, type Issue, type Payload } from "../einvoicing/provider";
import {
  decidingAnswer,
  IN_FLIGHT_MS,
  lastDayOf,
  nextTry,
  type PastAttempt,
  WAITING_STATUSES,
  type WaitingStatus,
  winningSend,
} from "../einvoicing/sending";
import { guideQrOf } from "../einvoicing/sunat/cdr";
import { VOID_DAYS } from "../einvoicing/voiding";
import { type AuditEntry, recordAudit } from "../lib/audit";
import { type BranchAccess, lockBranchRow, systemBranches } from "../lib/branch-access";
import { describeError, fail } from "../lib/errors";
import type { SendJob } from "../lib/send-queue";
import { inTransaction, lockRow } from "../lib/transaction";
import type { Write } from "../lib/write";
import type { SendingState } from "../schemas/sunat-attention";
import type { DocumentSending, GuideSending, SunatSending } from "../schemas/sunat-sending";
import type { Bindings } from "../types";
import { GUIDE_NOT_FOUND } from "./despatch-guides";
import { DESPATCH_GUIDE, despatchGuides } from "./guide-sending";
import { readVoid, SALES_VOID, salesVoids } from "./sales-voids";
import {
  type AnyOutcome,
  type BaseFacts,
  type Context,
  type FailedCall,
  type Kind,
  type QueuedTable,
  SALES_DOCUMENT,
  type Sendable,
  salesDocuments,
} from "./sendable";
import { openSunatAccount } from "./sunat-account";
import { recordAlerts } from "./sunat-alerts";
import { currentGuideAccountId, openGuideCredentials } from "./sunat-guide-account";

const {
  company,
  despatchGuide,
  salesDocument,
  sunatAccount,
  sunatAnswer,
  sunatAttempt,
  sunatFake,
  sunatFile,
  sunatPause,
} = schema;
type Reader = Pick<Database, "select">;

const NOT_FOUND = "Comprobante no encontrado.";
/** Longer than any call. Once it passes, whoever held the document is gone, and what it sent had time to arrive. */
const LEASE_MS = IN_FLIGHT_MS;
/** How often it looks again at a business that cannot send: no certificate, or production still off. */
const NOT_READY_MS = 60 * 60_000;

export interface DispatchOptions {
  /** The queue delivers this message again: whoever took it before may have left it half done. */
  redelivered?: boolean;
  /** Only tests give these. */
  provider?: EInvoicingProvider;
  guideProvider?: GuideProvider;
  now?: () => Date;
}

/** What a message asks for: see `dispatch`. */
export async function dispatchJob(
  db: Database,
  env: Bindings,
  job: SendJob,
  { provider, guideProvider, ...options }: DispatchOptions = {},
): Promise<Date | null> {
  const { tenantId } = job;
  if ("guideId" in job) {
    // Before opening them, as in `dispatch`.
    const credentialsId = await currentGuideAccountId(db, tenantId);
    const guides = await openGuideCredentials(db, env, tenantId);
    const kind = despatchGuides(
      (_, account, store) => guideProvider ?? connectGuides(env, account, guides, store),
      credentialsId,
    );
    return dispatch(db, env, kind, { tenantId, id: job.guideId }, options);
  }
  const connect = (...args: Parameters<typeof createProvider>) => provider ?? createProvider(...args);
  return "voidId" in job
    ? dispatch(db, env, salesVoids(connect), { tenantId, id: job.voidId }, options)
    : dispatch(db, env, salesDocuments(connect), { tenantId, id: job.documentId }, options);
}

/**
 * Takes something as far as it can go now: asks SUNAT, sends it, and saves each answer. Only one
 * worker holds it at a time. Returns when to call it again, or null when nobody has to.
 */
export async function dispatch<Provider, Facts extends BaseFacts, Outcome extends AnyOutcome>(
  db: Database,
  env: Bindings,
  kind: Sendable<Provider, Facts, Outcome>,
  { tenantId, id }: { tenantId: string; id: string },
  { redelivered = false, now = () => new Date() }: Omit<DispatchOptions, "provider" | "guideProvider"> = {},
): Promise<Date | null> {
  // Before opening it: if the owner saves another one meanwhile, `take` finds that it changed.
  const accountId = await currentAccountId(db, tenantId);
  const account = await openSunatAccount(db, env, tenantId);
  const provider = kind.connect(env, account, fakeStore(db, tenantId));
  const run: Run<Provider, Facts, Outcome> = { db, kind, tenantId, id, provider, accountId, account, now, redelivered };

  let wanted: "send" | "lookup" | null = null;
  let lease: Date | null = null;
  for (;;) {
    const taken: Taken<Provider, Facts> = await take(run, wanted, lease);
    if ("retryAt" in taken) return taken.retryAt;
    const outcome: Outcome | FailedCall = taken.failed ?? (await call(run, taken));
    const saved: Awaited<ReturnType<typeof settle>> = await settleSurely(run, taken, outcome);
    if ("retryAt" in saved) return saved.retryAt;
    wanted = saved.next;
    lease = taken.lease;
  }
}

/** What is being sent. */
type Target = { kind: Kind; tenantId: string; id: string };
type Run<Provider, Facts extends BaseFacts, Outcome extends AnyOutcome> = {
  db: Database;
  kind: Sendable<Provider, Facts, Outcome>;
  tenantId: string;
  id: string;
  /** Null: this business cannot send now. */
  provider: Provider | null;
  /** The one saved when it started, even if it cannot be used. */
  accountId: string | null;
  account: { id: string; login: { ruc: string } } | null;
  now: () => Date;
  redelivered: boolean;
};
type Hold<Provider, Facts> = {
  step: "send" | "lookup";
  attemptId: string;
  on: Context<Provider, Facts>;
  lease: Date;
  payload: Payload | null;
  /** Whose certificate signed the file. */
  signedBy: string | null;
  /** Known without calling: the file could not be made. */
  failed?: FailedCall;
};
type Taken<Provider, Facts> = Hold<Provider, Facts> | { retryAt: Date | null };

/** Holds it and saves the attempt, before calling anyone. `held`: the lease that this run already has. */
function take<Provider, Facts extends BaseFacts, Outcome extends AnyOutcome>(
  run: Run<Provider, Facts, Outcome>,
  wanted: "send" | "lookup" | null,
  held: Date | null,
): Promise<Taken<Provider, Facts>> {
  const { db, kind, tenantId, id, provider, account } = run;
  const own = { tenantId, [kind.owner]: id };
  return inTransaction(db, async (tx) => {
    const now = run.now();
    const row = await lockQueued(tx, run);
    // Another database: a preview keeps its queue and gets a new copy of staging.
    if (!row) return { retryAt: null };
    const { sendNextAt } = row;
    if (!sendNextAt || !isWaiting(row.status)) return { retryAt: null };
    let status: WaitingStatus = row.status;
    if (held) {
      if (sendNextAt.getTime() !== held.getTime()) return { retryAt: null };
    } else if (sendNextAt > now) {
      // Someone else has it, or already left a message for then. Unless that one is this same message,
      // or the clocks of the database and the Worker differ a little.
      const mine = run.redelivered || sendNextAt.getTime() - now.getTime() < 60_000;
      return { retryAt: mine ? sendNextAt : null };
    }
    if (await isPaused(tx, tenantId, kind)) return { retryAt: null };
    if (status === "sending" && !held) {
      // Its worker is gone, and nobody knows if it arrived.
      status = "unknown";
      await auditStatus(tx, run, row.status, status);
    }
    const facts = await kind.load(tx, tenantId, id);
    if (run.accountId !== (await currentAccountId(tx, tenantId)) || (await kind.loginChanged?.(tx, tenantId))) {
      // The owner has just saved another one: start again with the new one.
      await update(tx, run, { status, sendNextAt: now });
      return { retryAt: now };
    }
    if (!provider || (account && account.login.ruc !== facts.issuerRuc)) {
      // No message: the scheduled run or whoever saves the certificate looks at it again.
      await update(tx, run, { status, sendNextAt: new Date(now.getTime() + NOT_READY_MS) });
      return { retryAt: null };
    }

    const past = toPast(await attemptsOf(tx, run));
    const files = await tx
      .select()
      .from(sunatFile)
      .where(and(eq(sunatFile.tenantId, tenantId), eq(sunatFile[kind.owner], id)))
      .orderBy(asc(sunatFile.id));
    const progress = { status, past, hashes: files.map(({ hash }) => hash), now };
    const on: Context<Provider, Facts> = { provider, facts, progress };
    const step = wanted ? { do: wanted } : kind.firstStep(on);
    if (step.do === "wait") {
      await update(tx, run, { status, sendNextAt: step.until });
      return { retryAt: step.until };
    }

    const lease = new Date(now.getTime() + LEASE_MS);
    let file = files.at(-1);
    let failed: FailedCall | undefined;
    // One asked for without a file was sent after the backup that was restored (`after-restore sent`). It is signed again
    // to compare it with what SUNAT has.
    if (!file || (step.do === "send" && kind.needsNewFile(on, file.accountId === (account?.id ?? null)))) {
      const made = await prepare(kind, on, tx);
      if ("issues" in made) {
        file = undefined;
        failed = { kind: "not_reported", retryable: false, issues: made.issues };
      } else {
        [file] = await tx
          .insert(sunatFile)
          .values({ ...own, accountId: account?.id, ...made })
          .returning();
        progress.hashes.push(made.hash);
      }
    }
    const [attempt] = await tx
      .insert(sunatAttempt)
      .values({ ...own, kind: step.do, fileId: file?.id, createdAt: now })
      .returning();
    if (!attempt) throw new Error("The attempt was not inserted");
    await update(tx, run, { status: step.do === "send" ? "sending" : status, sendNextAt: lease });
    return {
      step: step.do,
      attemptId: attempt.id,
      on,
      lease,
      payload: file ?? null,
      signedBy: file?.accountId ?? null,
      ...(failed && { failed }),
    };
  });
}

async function prepare<Provider, Facts extends BaseFacts>(
  kind: Pick<Sendable<Provider, Facts, AnyOutcome>, "prepare">,
  on: Context<Provider, Facts>,
  tx: Transaction,
): Promise<Payload | { issues: Issue[] }> {
  try {
    const { fileName, xml, hash } = await kind.prepare(on, tx);
    return { fileName, xml, hash };
  } catch (error) {
    if (!(error instanceof InvalidRequestError)) throw error;
    return { issues: error.issues.map(({ path }) => ({ code: "INVALID_DATA", message: `Dato inválido: ${path}` })) };
  }
}

/** Whatever breaks here, it may have arrived. */
async function call<Provider, Facts extends BaseFacts, Outcome extends AnyOutcome>(
  { kind }: Run<Provider, Facts, Outcome>,
  { step, on, payload }: Hold<Provider, Facts>,
): Promise<Outcome | FailedCall> {
  try {
    if (step === "lookup") return await kind.lookUp(on, payload);
    if (!payload) throw new Error("There is no file to send");
    return await kind.send(on, payload);
  } catch (error) {
    // Only its name: the message could carry data of the document.
    console.error(`The call to SUNAT broke: ${error instanceof Error ? error.name : "unknown error"}`);
    return { kind: "unknown", issues: [{ code: "BROKEN_CALL", message: "No se pudo completar la llamada a SUNAT" }] };
  }
}

/** The answer may be the only copy of SUNAT's receipt, so a database that fails for a moment must not lose it. */
async function settleSurely<Provider, Facts extends BaseFacts, Outcome extends AnyOutcome>(
  run: Run<Provider, Facts, Outcome>,
  hold: Hold<Provider, Facts>,
  outcome: Outcome | FailedCall,
) {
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
function settle<Provider, Facts extends BaseFacts, Outcome extends AnyOutcome>(
  run: Run<Provider, Facts, Outcome>,
  { step, attemptId, on, lease, signedBy }: Hold<Provider, Facts>,
  outcome: Outcome | FailedCall,
): Promise<{ next: "send" | "lookup" } | { retryAt: Date | null }> {
  const { db, kind, tenantId } = run;
  const answered: AnyOutcome = outcome;
  return inTransaction(db, async (tx) => {
    const now = run.now();
    const blamesAccount = answered.kind === "account_blocked" || answered.accountProblem;
    // Waits for whoever is replacing the account. Before the document, in the same order as they do.
    if (blamesAccount) {
      await tx.select({ id: company.id }).from(company).where(eq(company.tenantId, tenantId)).for("no key update");
    }
    const row = await lockQueued(tx, run);
    if (!row) throw new Error("What was sent is not there");
    const { receipt, ...detail } = { receipt: null, ...answered };
    const [answer] = await tx
      .insert(sunatAnswer)
      .values({
        tenantId,
        attemptId,
        outcome: answered.kind,
        detail,
        ...(receipt && { receiptName: receipt.fileName, receipt: Buffer.from(receipt.zip) }),
      })
      .onConflictDoNothing()
      .returning({ id: sunatAnswer.id });
    // It was saved, and only the confirmation got lost.
    if (!answer && row.sendNextAt?.getTime() !== lease.getTime()) return { retryAt: row.sendNextAt };
    // It took longer than its lease and someone else has the document now. The answer stays, as proof.
    if (row.sendNextAt?.getTime() !== lease.getTime()) return { retryAt: null };

    const decision = kind.decide(step, outcome, on);
    const { status } = decision;
    let { next } = decision;
    if (decision.pause && answered.issues) {
      // A rejection is about the certificate of the file; the rest, about the login of the call.
      const guilty = answered.accountProblem ? signedBy : run.account?.id;
      // Without one, it is the fake.
      const isCurrent = !guilty || guilty === (await currentAccountId(tx, tenantId));
      const changed = !answered.accountProblem && (await kind.loginChanged?.(tx, tenantId));
      if (isCurrent && !changed) await pause(tx, tenantId, on.facts.pausedBy, answered.issues);
      // The owner already replaced it.
      else if (isWaiting(status)) next = "later";
    }
    const before = on.progress.status;
    // Without `answer`, this was already done and only the confirmation got lost.
    if (answer && before !== status) await auditStatus(tx, run, before, status, attemptId);
    if (next === "send" || next === "lookup") {
      await update(tx, run, { status });
      return { next };
    }

    const tries = decision.fresh ? 0 : row.sendTries;
    const retryAt = next === "later" ? nextTry(now, tries) : null;
    await update(tx, run, {
      status,
      // One that is paused waits for a person, but it must still be found when the sending resumes.
      sendNextAt: retryAt ?? (isWaiting(status) ? now : null),
      sendTries: retryAt ? tries + 1 : 0,
    });
    const audit = (entry: AuditEntry) => recordAudit(tx, { tenantId, userId: null }, entry);
    await kind.settled?.({ tx, tenantId, userId: null, branches: systemBranches(), audit }, on, status);
    const { pausedBy } = on.facts;
    if (status !== "accepted" && "documentId" in pausedBy) await recordAlerts(tx, now, { tenantId, ...pausedBy });
    return { retryAt };
  });
}

const auditStatus = (
  tx: Transaction,
  { kind, tenantId, id }: Target,
  before: string,
  after: string,
  attemptId?: string,
) =>
  recordAudit(
    tx,
    { tenantId, userId: null },
    {
      action: `${kind.entity}.sent`,
      entity: kind.entity,
      entityId: id,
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

async function pause(
  tx: Transaction,
  tenantId: string,
  pausedBy: BaseFacts["pausedBy"],
  issues: Issue[],
): Promise<void> {
  const [row] = await tx
    .insert(sunatPause)
    .values({ tenantId, ...pausedBy, issues })
    .onConflictDoNothing()
    .returning();
  // Only the first one: the rest were already on their way.
  if (!row) return;
  const entry = { action: "sunat_pause.created", entity: "sunat_pause", entityId: row.id, after: row };
  await recordAudit(tx, { tenantId, userId: null }, entry);
}

export const isWaiting = (status: string): status is WaitingStatus =>
  WAITING_STATUSES.includes(status as WaitingStatus);

type QueuedRow = { status: string; sendNextAt: Date | null; sendTries: number };
/** Every kind has these columns, with the types of `sales_document`. */
const queued = (table: QueuedTable) => table as typeof salesDocument;

async function lockQueued(tx: Transaction, { kind, tenantId, id }: Target): Promise<QueuedRow | undefined> {
  const table = queued(kind.table);
  const [row] = await tx
    .select({ status: table.status, sendNextAt: table.sendNextAt, sendTries: table.sendTries })
    .from(table)
    .where(and(eq(table.tenantId, tenantId), eq(table.id, id)))
    .for("no key update");
  return row;
}

export async function update(
  tx: Transaction,
  { kind, tenantId, id }: Target,
  values: Partial<QueuedRow>,
): Promise<void> {
  const table = queued(kind.table);
  await tx
    .update(table)
    .set(values as Partial<typeof table.$inferInsert>)
    .where(and(eq(table.tenantId, tenantId), eq(table.id, id)));
}

export const attemptsOf = (db: Reader, { kind, tenantId, id }: Target) =>
  db
    .select({
      id: sunatAttempt.id,
      kind: sunatAttempt.kind,
      fileId: sunatAttempt.fileId,
      at: sunatAttempt.createdAt,
      outcome: sunatAnswer.outcome,
      detail: sunatAnswer.detail,
      answerId: sunatAnswer.id,
      answeredAt: sunatAnswer.createdAt,
      receiptName: sunatAnswer.receiptName,
    })
    .from(sunatAttempt)
    .leftJoin(
      sunatAnswer,
      and(eq(sunatAnswer.tenantId, sunatAttempt.tenantId), eq(sunatAnswer.attemptId, sunatAttempt.id)),
    )
    .where(and(eq(sunatAttempt.tenantId, tenantId), eq(sunatAttempt[kind.owner], id)))
    .orderBy(asc(sunatAttempt.id));

type Detail = Partial<Pick<PastAttempt, "retryable" | "invalid" | "accountProblem" | "what" | "ended" | "ticket">> & {
  issues?: Issue[];
  observations?: Issue[];
};

export function toPast(attempts: Awaited<ReturnType<typeof attemptsOf>>): PastAttempt[] {
  return attempts.map(({ kind, at, outcome, detail }) => {
    const { retryable, invalid, accountProblem, what, ended, ticket } = (detail ?? {}) as Detail;
    return {
      kind,
      at,
      outcome: outcome as PastAttempt["outcome"],
      ...(retryable !== undefined && { retryable }),
      ...(invalid !== undefined && { invalid }),
      ...(accountProblem !== undefined && { accountProblem }),
      ...(what !== undefined && { what }),
      ...(ended !== undefined && { ended }),
      ...(ticket !== undefined && { ticket }),
    };
  });
}

/** What pauses apart: `documents` are facturas, boletas, credit notes and voids. */
type Service = "documents" | "guides";
type Paused = Pick<Kind, "pausedBy">;
const pausedOf = { documents: SALES_DOCUMENT, guides: DESPATCH_GUIDE } satisfies Record<Service, Paused>;
/** The pause that stops something of this kind. */
const isOpenPause = ({ pausedBy }: Paused) => and(isNotNull(sunatPause[pausedBy]), isNull(sunatPause.resumedAt));

async function currentPause(db: Reader, tenantId: string, kind: Paused) {
  const [row] = await db
    .select()
    .from(sunatPause)
    .where(and(eq(sunatPause.tenantId, tenantId), isOpenPause(kind)));
  return row;
}
const isPaused = async (db: Reader, tenantId: string, kind: Paused) =>
  (await currentPause(db, tenantId, kind)) !== undefined;

/** Whether any sales document or void leaves for SUNAT now. */
export async function sendingState(db: Database, env: Bindings, tenantId: string): Promise<SendingState> {
  if (await isPaused(db, tenantId, SALES_DOCUMENT)) return "paused";
  // Opening the account takes about 1 ms, and tells when its secrets no longer open.
  const provider = createProvider(env, await openSunatAccount(db, env, tenantId), fakeStore(db, tenantId));
  return provider ? "on" : "not_ready";
}

/** The same for guides. */
export async function guideSendingState(db: Database, env: Bindings, tenantId: string): Promise<SendingState> {
  if (await isPaused(db, tenantId, DESPATCH_GUIDE)) return "paused";
  const [account, guides] = await Promise.all([
    openSunatAccount(db, env, tenantId),
    openGuideCredentials(db, env, tenantId),
  ]);
  return connectGuides(env, account, guides, fakeStore(db, tenantId)) ? "on" : "not_ready";
}

/** Null when a guide cannot be sent: it needs the account of the documents and its own credentials. */
function connectGuides(
  env: Bindings,
  account: Parameters<typeof createProvider>[1],
  guides: Awaited<ReturnType<typeof openGuideCredentials>>,
  store: FakeStore,
) {
  return createGuideProvider(env, account && guides && { ...account, guides }, store);
}

/** What lost its message, or waited for something. For the scheduled run. */
export async function findOverdue(db: Database, now = new Date(), limit = 1000): Promise<SendJob[]> {
  const documents = await overdueOf(db, SALES_DOCUMENT, now, limit);
  const voids = await overdueOf(db, SALES_VOID, now, limit);
  const guides = await overdueOf(db, DESPATCH_GUIDE, now, limit);
  return [
    ...documents.map(({ tenantId, id }) => ({ tenantId, documentId: id })),
    ...voids.map(({ tenantId, id }) => ({ tenantId, voidId: id })),
    ...guides.map(({ tenantId, id }) => ({ tenantId, guideId: id })),
  ];
}

function overdueOf(db: Database, kind: Kind, now: Date, limit: number) {
  const table = queued(kind.table);
  const paused = db
    .select({ id: sunatPause.id })
    .from(sunatPause)
    .where(and(eq(sunatPause.tenantId, table.tenantId), isOpenPause(kind)));
  // One of each business in turn: a business that cannot send must not leave the others out.
  const turn = sql`row_number() over (partition by ${table.tenantId} order by ${table.sendNextAt})`;
  return db
    .select({ tenantId: table.tenantId, id: table.id })
    .from(table)
    .where(
      and(
        // The others have a message on its way.
        lt(table.sendNextAt, new Date(now.getTime() - 2 * 60_000)),
        inArray(table.status, [...WAITING_STATUSES]),
        notExists(paused),
      ),
    )
    .orderBy(turn, asc(table.sendNextAt))
    .limit(limit);
}

/** Everything of the business that waits, except its guides, to try it now. One being sent right now is left alone. */
export async function wakeDocuments(w: Pick<Write, "tx" | "tenantId">): Promise<SendJob[]> {
  const { tenantId } = w;
  const documents = await wake(w, SALES_DOCUMENT);
  const voids = await wake(w, SALES_VOID);
  return [
    ...documents.map(({ id }) => ({ tenantId, documentId: id })),
    ...voids.map(({ id }) => ({ tenantId, voidId: id })),
  ];
}

/** The same with its guides. */
export async function wakeGuides(w: Pick<Write, "tx" | "tenantId">): Promise<SendJob[]> {
  const guides = await wake(w, DESPATCH_GUIDE);
  return guides.map(({ id }) => ({ tenantId: w.tenantId, guideId: id }));
}

function wake({ tx, tenantId }: Pick<Write, "tx" | "tenantId">, kind: Kind) {
  const table = queued(kind.table);
  const now = new Date();
  // Its worker is gone.
  const abandoned = and(eq(table.status, "sending"), lte(table.sendNextAt, now));
  return tx
    .update(table)
    .set({ sendNextAt: now, sendTries: 0 })
    .where(
      and(eq(table.tenantId, tenantId), or(inArray(table.status, ["pending", "processing", "unknown"]), abandoned)),
    )
    .returning({ id: table.id });
}

export async function getSending(db: Database, tenantId: string): Promise<SunatSending> {
  return {
    ...(await getSendingOf(db, tenantId, SALES_DOCUMENT)),
    guides: await getSendingOf(db, tenantId, DESPATCH_GUIDE),
  };
}

async function getSendingOf(db: Database, tenantId: string, kind: Kind): Promise<Omit<SunatSending, "guides">> {
  const table = queued(kind.table);
  const current = await currentPause(db, tenantId, kind);
  const rows = await db
    .select({ status: table.status, documents: count() })
    .from(table)
    .where(and(eq(table.tenantId, tenantId), inArray(table.status, [...schema.UNRESOLVED_STATUSES])))
    .groupBy(table.status);
  return {
    pause: current ? { since: current.createdAt.toISOString(), issues: current.issues } : null,
    unresolved: Object.fromEntries(rows.map(({ status, documents }) => [status, documents])),
  };
}

/** After fixing what paused it. */
export async function resumeSending(w: Write, service: Service = "documents"): Promise<SendJob[]> {
  const { tx, tenantId, userId } = w;
  const [row] = await tx
    .update(sunatPause)
    .set({ resumedAt: new Date(), resumedBy: userId })
    .where(and(eq(sunatPause.tenantId, tenantId), isOpenPause(pausedOf[service])))
    .returning();
  if (!row) fail(409, "El envío a SUNAT no está en pausa.");
  await w.audit({ action: "sunat_pause.resumed", entity: "sunat_pause", entityId: row.id, after: row });
  return service === "guides" ? wakeGuides(w) : wakeDocuments(w);
}

/** The document, its calls to SUNAT, and which file and which answer are the ones that count. */
async function readSending(db: Reader, tenantId: string, branches: BranchAccess, documentId: string) {
  const mine = and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.id, documentId));
  const [row] = await db
    .select()
    .from(salesDocument)
    .where(and(mine, branches.where(salesDocument.branchId)));
  if (!row) fail(404, NOT_FOUND);
  const attempts = await attemptsOf(db, { kind: SALES_DOCUMENT, tenantId, id: documentId });
  return { row, ...whichCount(row.status, attempts, toPast(attempts)) };
}

async function readGuideSending(db: Reader, tenantId: string, branches: BranchAccess, guideId: string) {
  const mine = and(eq(despatchGuide.tenantId, tenantId), eq(despatchGuide.id, guideId));
  const [row] = await db
    .select()
    .from(despatchGuide)
    .where(and(mine, branches.where(despatchGuide.branchId)));
  if (!row) fail(404, GUIDE_NOT_FOUND);
  const attempts = await attemptsOf(db, { kind: DESPATCH_GUIDE, tenantId, id: guideId });
  return { row, ...whichCount(row.status, attempts, withTickets(toPast(attempts))) };
}

/**
 * SUNAT may have it, sent from a database that was lost: saves a send without an answer. It is asked about before it is
 * sent, where it can be, and "already registered" means that it is ours. `unknown`, because `pending` says that SUNAT does not have it.
 */
export async function markAsSent(
  tx: Transaction,
  target: Target,
  { fileId }: { fileId?: string | undefined } = {},
): Promise<void> {
  const { kind, tenantId, id } = target;
  await tx.insert(sunatAttempt).values({ id: newId(), tenantId, [kind.owner]: id, kind: "send" as const, fileId });
  await update(tx, target, { status: "unknown", sendNextAt: new Date(), sendTries: 0 });
}

/** One marked as sent after restoring a backup has no file: it was signed again later. */
const fileThatCounts = (attempts: Awaited<ReturnType<typeof attemptsOf>>, past: PastAttempt[]) =>
  attempts[winningSend(past)]?.fileId ?? attempts.findLast(({ fileId }) => fileId)?.fileId ?? null;

function whichCount(status: string, attempts: Awaited<ReturnType<typeof attemptsOf>>, past: PastAttempt[]) {
  const answer = attempts[decidingAnswer(status, past)];
  return {
    attempts,
    fileId: fileThatCounts(attempts, past),
    answerId: answer?.receiptName ? answer.answerId : null,
  };
}

/** The signed file that SUNAT has, or else the last one that was sent, byte by byte: any change breaks its signature. */
export async function getSentFile(db: Database, tenantId: string, branches: BranchAccess, documentId: string) {
  const { fileId } = await readSending(db, tenantId, branches, documentId);
  if (!fileId) fail(404, "Este comprobante todavía no tiene XML: aún no se envía a SUNAT.");
  return readFile(db, tenantId, fileId);
}

export async function getSentGuide(db: Database, tenantId: string, branches: BranchAccess, guideId: string) {
  const { fileId } = await readGuideSending(db, tenantId, branches, guideId);
  if (!fileId) fail(404, "Esta guía todavía no tiene XML: aún no se envía a SUNAT.");
  return readFile(db, tenantId, fileId);
}

async function readFile(db: Database, tenantId: string, fileId: string) {
  const [file] = await db
    .select({ name: sunatFile.fileName, xml: sunatFile.xml })
    .from(sunatFile)
    .where(and(eq(sunatFile.tenantId, tenantId), eq(sunatFile.id, fileId)));
  if (!file) throw new Error("The file that was sent is missing");
  return { fileName: `${file.name}.xml`, data: Uint8Array.from(new TextEncoder().encode(file.xml)) };
}

/** The signed answer (CDR) with which SUNAT accepted or rejected it, the zip as it came. */
export async function getReceipt(db: Database, tenantId: string, branches: BranchAccess, documentId: string) {
  const { answerId } = await readSending(db, tenantId, branches, documentId);
  if (!answerId) fail(404, "SUNAT todavía no entrega la constancia (CDR) de este comprobante.");
  return readReceipt(db, tenantId, answerId);
}

export async function getGuideReceipt(db: Database, tenantId: string, branches: BranchAccess, guideId: string) {
  const { answerId } = await readGuideSending(db, tenantId, branches, guideId);
  if (!answerId) fail(404, "SUNAT todavía no entrega la constancia (CDR) de esta guía.");
  return readReceipt(db, tenantId, answerId);
}

async function readReceipt(db: Database, tenantId: string, answerId: string) {
  const [answer] = await db
    .select({ fileName: sunatAnswer.receiptName, data: sunatAnswer.receipt })
    .from(sunatAnswer)
    .where(and(eq(sunatAnswer.tenantId, tenantId), eq(sunatAnswer.id, answerId)));
  if (!answer?.fileName || !answer.data) throw new Error("The receipt is missing");
  return { fileName: answer.fileName, data: new Uint8Array(answer.data) };
}

export async function getDocumentSending(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  documentId: string,
): Promise<DocumentSending> {
  const { row, attempts, fileId, answerId } = await readSending(db, tenantId, branches, documentId);
  const sending = await describeSending(db, tenantId, row, attempts, fileId);
  return {
    ...sending,
    lastDay: lastDayOf(row),
    files: { xml: sending.hash !== null, cdr: answerId !== null },
  };
}

export async function getGuideSending(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  guideId: string,
): Promise<GuideSending> {
  const { row, attempts, fileId, answerId } = await readGuideSending(db, tenantId, branches, guideId);
  const sending = await describeSending(db, tenantId, row, attempts, fileId, DESPATCH_GUIDE);
  return {
    ...sending,
    lastDay: lastGuideDay(row.issueDate),
    files: { xml: sending.hash !== null, cdr: answerId !== null },
    qr: row.status === "accepted" && answerId ? guideQrOf((await readReceipt(db, tenantId, answerId)).data) : null,
  };
}

/** The same of its last void. Its files have no download. */
export async function getVoidSending(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  documentId: string,
): Promise<DocumentSending> {
  const row = await readVoid(db, tenantId, branches, documentId);
  const attempts = await attemptsOf(db, { kind: SALES_VOID, tenantId, id: row.id });
  const fileId = fileThatCounts(attempts, toPast(attempts));
  const sending = await describeSending(db, tenantId, row, attempts, fileId);
  return { ...sending, lastDay: daysAfter(row.issueDate, VOID_DAYS), files: { xml: false, cdr: false } };
}

const daysAfter = (day: string, days: number) =>
  new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);

async function hashOf(db: Reader, tenantId: string, fileId: string | null): Promise<string | null> {
  if (!fileId) return null;
  const [file] = await db
    .select({ hash: sunatFile.hash })
    .from(sunatFile)
    .where(and(eq(sunatFile.tenantId, tenantId), eq(sunatFile.id, fileId)));
  return file?.hash ?? null;
}

/** Digest of the signature of a document, which its paper must have. Null until it is signed, to be sent. */
export async function getSignature(db: Reader, tenantId: string, branches: BranchAccess, documentId: string) {
  const { fileId } = await readSending(db, tenantId, branches, documentId);
  return hashOf(db, tenantId, fileId);
}

async function describeSending(
  db: Database,
  tenantId: string,
  row: QueuedRow,
  attempts: Awaited<ReturnType<typeof attemptsOf>>,
  fileId: string | null,
  kind: Paused = SALES_DOCUMENT,
): Promise<Omit<DocumentSending, "lastDay" | "files">> {
  const hash = await hashOf(db, tenantId, fileId);
  const paused = await isPaused(db, tenantId, kind);
  return {
    status: row.status,
    nextTryAt: paused ? null : (row.sendNextAt?.toISOString() ?? null),
    paused,
    hash,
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
  const row = await lockBranchRow(w, salesDocument, documentId, NOT_FOUND);
  await retry(w, SALES_DOCUMENT, row, {
    sending: "Este comprobante se está enviando ahora.",
    over: "Este comprobante no se puede enviar otra vez.",
  });
  return { tenantId: w.tenantId, documentId };
}

/** The same with the last void of a document. */
export async function retryVoid(w: Write, documentId: string): Promise<SendJob> {
  const { tx, tenantId, branches } = w;
  const { id } = await readVoid(tx, tenantId, branches, documentId);
  await retry(w, SALES_VOID, await lockRow(tx, schema.salesVoid, tenantId, id), {
    sending: "La anulación se está enviando ahora.",
    over: "Esta anulación ya terminó.",
  });
  return { tenantId, voidId: id };
}

export async function retryGuide(w: Write, guideId: string): Promise<SendJob> {
  const row = await lockBranchRow(w, despatchGuide, guideId, GUIDE_NOT_FOUND);
  await retry(w, DESPATCH_GUIDE, row, {
    sending: "Esta guía se está enviando ahora.",
    over: "Esta guía no se puede enviar otra vez.",
  });
  return { tenantId: w.tenantId, guideId };
}

async function retry(w: Write, kind: Kind, row: QueuedRow & { id: string }, says: { sending: string; over: string }) {
  const { tx, tenantId, audit } = w;
  if (await isPaused(tx, tenantId, kind)) fail(409, "El envío a SUNAT está en pausa. El dueño debe reanudarlo.");
  const now = new Date();
  if (row.status === "sending" && row.sendNextAt && row.sendNextAt > now) fail(409, says.sending);
  if (row.status !== "needs_fix" && !isWaiting(row.status)) fail(409, says.over);
  const status = row.status === "needs_fix" ? "pending" : row.status;
  await update(tx, { kind, tenantId, id: row.id }, { status, sendNextAt: now, sendTries: 0 });
  await audit({
    action: `${kind.entity}.retried`,
    entity: kind.entity,
    entityId: row.id,
    before: { status: row.status },
    after: { status },
  });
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
