import { getMeta, localDb, type OutboxEntry } from "../local-db";

export type ResendType = OutboxEntry["type"];

/** `loan_first`: it pays back a loan that is still refused, and the server would refuse it for that. */
export type ResendResult = "queued" | "loan_first" | "not_possible";

/**
 * Queues again a sale or movement that the server refused, for the next sync. Only a person asks for it: the
 * same sale may have been typed again meanwhile. Not possible when it is not refused any more, or when its
 * register is not the active one, whose token would get it refused again.
 */
export async function resendRejected(type: ResendType, id: string): Promise<ResendResult> {
  const { saleNotes, cashMovements, outbox, meta } = localDb;
  return localDb.transaction("rw", [saleNotes, cashMovements, outbox, meta], async () => {
    const movement = type === "cash_movement.push" ? await cashMovements.get(id) : undefined;
    const record = movement ?? (await saleNotes.get(id));
    const device = await getMeta("device");
    if (record?.syncStatus !== "rejected" || record.registerId !== device?.registerId) return "not_possible";
    if (movement?.relatedMovementId) {
      const loan = await cashMovements.get(movement.relatedMovementId);
      if (loan?.syncStatus === "rejected") return "loan_first";
    }
    const changes = { syncStatus: "pending", rejectReason: undefined } as const;
    await (movement ? cashMovements.update(id, changes) : saleNotes.update(id, changes));
    await outbox.add({ type, entityId: id, createdAt: new Date().toISOString(), attempts: 0 });
    return "queued";
  });
}
