import { createMessage, fitsInQueue, type Message } from "@ticketya/contracts";
import { createDb, type Database, schema } from "@ticketya/db";
import { and, asc, eq, inArray, isNotNull, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { filterOnly } from "../lib/sql";
import type { Bindings } from "../types";
import { buildMessage, ITEM_LINKED, loadSales } from "./erp-messages";

const { domainEvent, saleNote, tenantSettings } = schema;

type EventRow = typeof domainEvent.$inferSelect;
type DeliveryError = NonNullable<EventRow["deliveryError"]>;
type DeliveryEnv = Pick<Bindings, "DB" | "SALES_QUEUE">;

export const ISSUED = "sale_note.issued";
export const VOIDED = "sale_note.voided";
/** What follows its sale: it waits with it, and is not sent if the sale never will be. */
export const FOLLOWERS = [VOIDED, ITEM_LINKED];
/** Everything the ERP gets. */
export const DELIVERED = [ISSUED, ...FOLLOWERS];

/** Events read, built and queued together. */
const BATCH_SIZE = 25;
/** The cron comes back in 10 minutes for the rest. */
const MAX_BATCHES = 20;
/** Events classified per statement: D1 refuses to change hundreds of thousands of rows at once. */
const CLASSIFY_SIZE = 1000;
/** Statements per run. A long history takes several; the newest events go first. */
const MAX_CLASSIFY = 10;
/** `sendBatch` takes 256 KB in all, a little of it for its own use. */
const MAX_BATCH_BYTES = 250_000;

const MINUTE = 60_000;
/** How long an event stays reserved. If the Worker stops half way, it is sent again after this. */
const LEASE_MS = 5 * MINUTE;
/** Wait before trying again: four times longer after each attempt, up to `max`. */
const RETRY = {
  /** The queue took it, but the ERP has not confirmed it. */
  unconfirmed: { first: 60 * MINUTE, max: 7 * 24 * 60 * MINUTE },
  failed: { first: 5 * MINUTE, max: 6 * 60 * MINUTE },
};

/**
 * How it ended and when to try again. Only finished attempts in a row with the same outcome count, or a
 * queue that was down for hours would leave its sales without a repeat for days. A dead letter was
 * queued like any other, so it does not start the count again.
 */
function outcome({ first, max }: { first: number; max: number }, startsAgain: SQL) {
  const attempts = sql`case when ${startsAgain} then 1 else ${domainEvent.deliveryAttempts} + 1 end`;
  return {
    deliveryAttempts: attempts,
    nextDeliveryAt: sql`${Date.now()} + min(${max}, ${first} << (2 * min(${attempts} - 1, 10)))`,
  };
}

const wasQueued = sql`(${domainEvent.deliveryError} is null or ${domainEvent.deliveryError} = 'dead_letter')`;

/** Events that are still to be delivered, in the words of `domain_event_delivery_idx`. */
export const undelivered = and(isNull(domainEvent.confirmedAt), isNull(domainEvent.deliveryHold));

/**
 * Decides, once per event, whether the ERP has to get it (docs/ERP.md, section 4):
 * - A sale received before the ERP was enabled is not sent: its goods left before the opening count.
 * - One received later but issued before waits for someone to decide.
 * - A void or a link follows its sale: it waits with it, and is not sent if the sale never will be.
 */
async function classify(db: Database, tenantId: string, enabledAt: Date): Promise<void> {
  const enabled = enabledAt.getTime();
  const now = Date.now();
  const issue = alias(domainEvent, "issue");
  // Newest first: in the index, events with the same time are in the order they were inserted.
  const unclassified = (type: string) =>
    db
      .select({ id: domainEvent.id })
      .from(domainEvent)
      .where(
        and(
          eq(domainEvent.tenantId, tenantId),
          eq(domainEvent.type, type),
          undelivered,
          isNull(domainEvent.nextDeliveryAt),
        ),
      )
      .orderBy(sql`rowid desc`)
      .limit(CLASSIFY_SIZE);

  for (let n = 0; n < MAX_CLASSIFY; n++) {
    const { meta } = await db
      .update(domainEvent)
      .set({
        deliveryHold: sql`case when ${saleNote.receivedAt} < ${enabled} then 'skipped' when ${saleNote.issuedAt} < ${enabled} then 'review' end`,
        nextDeliveryAt: sql`case when ${saleNote.receivedAt} >= ${enabled} and ${saleNote.issuedAt} >= ${enabled} then ${now} end`,
      })
      .from(saleNote)
      .where(and(inArray(domainEvent.id, unclassified(ISSUED)), eq(saleNote.id, domainEvent.aggregateId)));
    if (meta.changes < CLASSIFY_SIZE) break;
  }
  // Those of sales still to be decided stay here, so all of them are looked at: they are few.
  await db
    .update(domainEvent)
    .set({
      deliveryHold: sql`${issue.deliveryHold}`,
      nextDeliveryAt: sql`case when ${issue.deliveryHold} is null then ${now} end`,
    })
    .from(issue)
    .where(
      and(
        eq(domainEvent.tenantId, tenantId),
        inArray(domainEvent.type, FOLLOWERS),
        undelivered,
        isNull(domainEvent.nextDeliveryAt),
        eq(issue.tenantId, tenantId),
        eq(issue.aggregateId, domainEvent.aggregateId),
        eq(issue.type, ISSUED),
        // Classified, and not waiting for a decision.
        or(
          inArray(issue.deliveryHold, ["left_out", "skipped"]),
          and(isNull(issue.deliveryHold), isNotNull(issue.nextDeliveryAt)),
        ),
      ),
    );
}

/** Reserves the next events, so that a sync and the cron running at once do not send the same ones. */
async function claim(db: Database, tenantId: string): Promise<EventRow[]> {
  const now = Date.now();
  const due = db
    .select({ id: domainEvent.id })
    .from(domainEvent)
    .where(
      and(
        eq(domainEvent.tenantId, tenantId),
        inArray(domainEvent.type, DELIVERED),
        undelivered,
        lte(domainEvent.nextDeliveryAt, new Date(now)),
      ),
    )
    .orderBy(asc(domainEvent.nextDeliveryAt), asc(domainEvent.createdAt))
    .limit(BATCH_SIZE);
  return db
    .update(domainEvent)
    .set({ nextDeliveryAt: new Date(now + LEASE_MS) })
    .where(inArray(domainEvent.id, due))
    .returning();
}

async function markPublished(db: Database, tenantId: string, ids: string[]): Promise<void> {
  await db
    .update(domainEvent)
    .set({ publishedAt: new Date(), deliveryError: null, ...outcome(RETRY.unconfirmed, sql`not ${wasQueued}`) })
    .where(and(filterOnly(domainEvent.tenantId, tenantId), inArray(domainEvent.id, ids)));
}

async function markFailed(db: Database, tenantId: string, ids: string[], error: DeliveryError): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(domainEvent)
    .set({ deliveryError: error, ...outcome(RETRY.failed, wasQueued) })
    .where(and(filterOnly(domainEvent.tenantId, tenantId), inArray(domainEvent.id, ids)));
}

/** The ERP has them: they are not sent again. The first confirmation of each one stays. */
export async function confirmDelivery(db: Database, tenantId: string, ids: string[]): Promise<void> {
  // D1 accepts 100 parameters per statement.
  for (let start = 0; start < ids.length; start += 50) {
    await db
      .update(domainEvent)
      .set({ confirmedAt: new Date(), deliveryError: null })
      .where(
        and(
          filterOnly(domainEvent.tenantId, tenantId),
          inArray(domainEvent.id, ids.slice(start, start + 50)),
          isNull(domainEvent.confirmedAt),
        ),
      );
  }
}

function splitBySize(messages: Message[]): Message[][] {
  const batches: Message[][] = [];
  let size = 0;
  for (const message of messages) {
    const bytes = new TextEncoder().encode(JSON.stringify(message)).byteLength;
    const last = batches.at(-1);
    if (last && size + bytes <= MAX_BATCH_BYTES) {
      last.push(message);
      size += bytes;
    } else {
      batches.push([message]);
      size = bytes;
    }
  }
  return batches;
}

/** What the queue takes instead of a message that is too big for it. The ERP asks for the rest with `readDelivery`. */
const noticeOf = ({ id, type, tenantId, occurredAt }: Message): Message =>
  createMessage({ id, type: "message.large", version: 1, tenantId, occurredAt, data: { type } });

/** A message of the outbox as it is sent, whatever its size. Null when the tenant has none with that id. */
export async function readDelivery(db: Database, tenantId: string, id: string): Promise<Message | null> {
  const event = await db.query.domainEvent.findFirst({
    where: and(
      eq(domainEvent.tenantId, tenantId),
      eq(domainEvent.id, id),
      inArray(domainEvent.type, DELIVERED),
      // Not what someone decided to keep out of the ERP.
      isNull(domainEvent.deliveryHold),
    ),
  });
  return event ? buildMessage(event, await loadSales(db, tenantId, [event])) : null;
}

/** Returns false when the queue refused something: the rest would only fail too. */
async function publish(env: DeliveryEnv, db: Database, tenantId: string, events: EventRow[]): Promise<boolean> {
  const sales = await loadSales(db, tenantId, events);
  const ready: Message[] = [];
  const invalid: string[] = [];
  for (const event of events) {
    try {
      const message = buildMessage(event, sales);
      ready.push(fitsInQueue(message) ? message : noticeOf(message));
    } catch (error) {
      console.error("Could not build a message for the ERP", { tenantId, eventId: event.id, error });
      invalid.push(event.id);
    }
  }
  await markFailed(db, tenantId, invalid, "invalid");

  for (const batch of splitBySize(ready)) {
    const ids = batch.map((message) => message.id);
    try {
      await env.SALES_QUEUE.sendBatch(batch.map((body) => ({ body })));
    } catch (error) {
      console.error("The queue refused sales for the ERP", { tenantId, count: ids.length, error });
      // Those not tried yet too: their reservation would only delay them.
      const rest = ready.slice(ready.indexOf(batch[0] as Message)).map((message) => message.id);
      await markFailed(db, tenantId, rest, "queue_failed");
      return false;
    }
    // Only now. If this fails, the reservation ends and the same message is sent again.
    await markPublished(db, tenantId, ids);
  }
  return true;
}

/**
 * Puts the tenant's undelivered sales and voids in the queue of the ERP; nothing for a tenant
 * without it. Never throws: whatever fails stays in the outbox for the next run.
 */
export async function deliverSales(env: DeliveryEnv, db: Database, tenantId: string): Promise<void> {
  try {
    const settings = await db.query.tenantSettings.findFirst({
      where: eq(tenantSettings.tenantId, tenantId),
      columns: { erpEnabledAt: true },
    });
    if (!settings?.erpEnabledAt) return;
    await classify(db, tenantId, settings.erpEnabledAt);
    for (let n = 0; n < MAX_BATCHES; n++) {
      const events = await claim(db, tenantId);
      if (events.length === 0 || !(await publish(env, db, tenantId, events)) || events.length < BATCH_SIZE) return;
    }
  } catch (error) {
    console.error("Delivering sales to the ERP failed", { tenantId, error });
  }
}

/** Cron: whatever the run after each sync could not send, and what the ERP has not confirmed. */
export async function deliverAllSales(env: DeliveryEnv): Promise<void> {
  const db = createDb(env.DB);
  const tenants = await db
    .select({ tenantId: tenantSettings.tenantId })
    .from(tenantSettings)
    .where(isNotNull(tenantSettings.erpEnabledAt));
  for (const { tenantId } of tenants) await deliverSales(env, db, tenantId);
}
