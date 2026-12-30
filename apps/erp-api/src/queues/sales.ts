import { ContractError, parseMessage, type Message as TicketyaMessage } from "@ticketya/contracts";
import { z } from "zod";
import { openDb } from "../lib/db";
import { describeError } from "../lib/errors";
import { trySendSoon } from "../lib/send-queue";
import { issueRequestedDocuments, recoverBeforeVoid } from "../services/register-sale-documents";
import { tryFollow } from "../services/register-sale-follow";
import { reportSales } from "../services/register-sale-reports";
import { isSaleMessage, receiveSaleMessage } from "../services/register-sales";
import type { Bindings } from "../types";

/** Each environment adds its own suffix. */
export const isSalesQueue = (queue: string) => queue.startsWith("ticketya-sales");

const envelopeSchema = z.object({ id: z.uuid(), tenantId: z.string() });
/** For the log: which message, and of which business. */
function idOf(body: unknown): string {
  const envelope = envelopeSchema.safeParse(body);
  return envelope.success ? `${envelope.data.id} (${envelope.data.tenantId})` : "without an id";
}

/** A message too big for the queue comes as a notice, and TicketYa gives the whole one. */
async function wholeMessage(message: TicketyaMessage, env: Bindings): Promise<TicketyaMessage> {
  if (message.type !== "message.large") return message;
  const { id, tenantId } = message;
  const whole = parseMessage(await env.TICKETYA.readMessage(env.ERP_SERVICE_SECRET ?? "", tenantId, id));
  if (whole.id !== id || whole.tenantId !== tenantId) throw new Error("TicketYa gave another message");
  return whole;
}

/** What a batch saved, by business. */
type Saved = Map<string, { ids: string[]; messages: Message<unknown>[]; saleNoteIds: string[] }>;

/** Between one try and the next. After the last one, TicketYa gets it back in its dead-letter queue. */
const RETRY_SECONDS = 60;

/**
 * Sales and voids of TicketYa. Each one is saved in its own transaction and only then confirmed. TicketYa
 * keeps sending what was not confirmed, so nothing is lost here: not one that cannot be saved, nor one of a
 * type or version that this code does not know yet.
 */
export async function handleSales(batch: MessageBatch<unknown>, env: Bindings): Promise<void> {
  const { db, close } = openDb(env);
  const saved: Saved = new Map();
  try {
    for (const message of batch.messages) {
      try {
        const sale = await wholeMessage(parseMessage(message.body), env);
        if (!isSaleMessage(sale)) throw new ContractError("unknown_type", `Nobody reads "${sale.type}" here`, sale.id);
        if (sale.type === "sale_note.voided") {
          await trySendSoon(env, await recoverBeforeVoid(db, sale.tenantId, sale.data.saleNoteId));
        }
        await receiveSaleMessage(db, sale);
        const ofTenant = saved.get(sale.tenantId) ?? { ids: [], messages: [], saleNoteIds: [] };
        saved.set(sale.tenantId, ofTenant);
        ofTenant.ids.push(sale.id);
        ofTenant.messages.push(message);
        ofTenant.saleNoteIds.push(sale.data.saleNoteId);
      } catch (error) {
        // The message of a `ContractError` has no values, which could be personal data.
        const reason = error instanceof ContractError ? error.message : describeError(error);
        console.error(`The message ${idOf(message.body)} of TicketYa could not be saved: ${reason}`);
        message.retry({ delaySeconds: RETRY_SECONDS });
      }
    }
    await confirm(saved, env);
    // The sales are safe and confirmed. What fails here is left for the scheduled run.
    for (const [tenantId, { saleNoteIds }] of saved) {
      await trySendSoon(env, await issueRequestedDocuments(db, { tenantId, saleNoteIds }));
      await tryFollow(db, env, tenantId);
      // Without waiting for SUNAT: the register wants the number.
      await reportSales(db, env, tenantId);
    }
  } catch (error) {
    console.error(`Documents of register sales were left for the scheduled run: ${describeError(error)}`);
  } finally {
    await close();
  }
}

async function confirm(saved: Saved, env: Bindings): Promise<void> {
  for (const [tenantId, { ids, messages }] of saved) {
    try {
      await env.TICKETYA.confirmMessages(env.ERP_SERVICE_SECRET ?? "", tenantId, ids);
      for (const message of messages) message.ack();
    } catch (error) {
      // They are saved. The next time they do nothing here but get confirmed.
      console.error(`TicketYa did not take the confirmation of ${ids.length} messages`, error);
      for (const message of messages) message.retry({ delaySeconds: RETRY_SECONDS });
    }
  }
}
