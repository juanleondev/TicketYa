import { createDb, schema } from "@ticketya/db";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Bindings } from "../types";

const { domainEvent } = schema;

const letterSchema = z.object({ id: z.string(), tenantId: z.string() });

/** The ERP consumer gives up on a message here. Each environment adds its own suffix. */
export const isSalesDeadLetterQueue = (queue: string) => queue.startsWith("ticketya-sales-dlq");

/**
 * Notes in the outbox what the ERP could not process, so the admin panel shows it. Nothing is lost
 * when a message leaves this queue: the outbox still has the event and sends it again.
 */
export async function handleSalesDeadLetters(batch: MessageBatch<unknown>, env: Bindings) {
  const db = createDb(env.DB);
  for (const message of batch.messages) {
    const letter = letterSchema.safeParse(message.body);
    if (!letter.success) {
      console.error("Unreadable message in the sales dead-letter queue", { queueMessageId: message.id });
      message.ack();
      continue;
    }
    const { id, tenantId } = letter.data;
    console.error("The ERP could not process a sale message", { tenantId, eventId: id });
    try {
      await db
        .update(domainEvent)
        .set({ deliveryError: "dead_letter" })
        .where(and(eq(domainEvent.tenantId, tenantId), eq(domainEvent.id, id), isNull(domainEvent.confirmedAt)));
      message.ack();
    } catch (error) {
      console.error("Could not record a dead letter", { tenantId, eventId: id, error });
      message.retry();
    }
  }
}
