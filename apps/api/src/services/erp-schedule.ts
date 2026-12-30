import type { schema } from "@ticketya/db";
import type { RestApiConnectorConfig } from "@ticketya/shared";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** Lima is UTC-5 all year. */
const LIMA = -5 * HOUR;
/** 11:30 p.m. in Lima, when the backup of the ERP wakes its database anyway (erp-backup.yml). */
const NIGHTLY_COPY = 23.5 * HOUR;
const OPENING = 6 * HOUR;
const CLOSING = 23 * HOUR;

type LastRun = Pick<typeof schema.syncRun.$inferSelect, "status"> | undefined;

/**
 * What the cron has to ask the ERP for now. Every question wakes its database, which is paid by the
 * hour and sleeps on its own: nothing is asked unless the ERP said that something changed, and
 * nothing at all at night except the full copy. That one repairs any notice that was lost.
 */
export function dueErpSync(
  { erp }: Pick<RestApiConnectorConfig, "erp">,
  lastRun: LastRun,
  now: number,
): "full" | "incremental" | null {
  const timeOfDay = (now + LIMA) % DAY;
  const sinceCopy = (timeOfDay - NIGHTLY_COPY + DAY) % DAY;
  if (sinceCopy >= HOUR && (timeOfDay < OPENING || timeOfDay >= CLOSING)) return null;

  const { cursor, fullAt, startedAt, changedAt } = erp ?? {};
  // After a failure, part of the changes may be lost: only a full copy is sure to have them.
  if (!cursor || !fullAt || fullAt < now - sinceCopy || lastRun?.status !== "succeeded") return "full";
  return changedAt && changedAt >= (startedAt ?? 0) ? "incremental" : null;
}
