import { sql } from "drizzle-orm";
import { check, date, pgTable, text, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { exchangeRateValue, id, softDelete, timestamps } from "./columns";
import { tenantId } from "./tenant";

/**
 * Soles per US dollar, one row per day it was published. A correction changes the row, so an
 * operation never points here: it stores the rate it used.
 */
export const exchangeRate = pgTable(
  "exchange_rate",
  {
    id: id(),
    tenantId: tenantId(),
    /** Day in Lima it is published for, which is the one taxes use: the market closed the day before. */
    date: date("date", { mode: "string" }).notNull(),
    buy: exchangeRateValue("buy").notNull(),
    sell: exchangeRateValue("sell").notNull(),
    source: text("source", { enum: ["sunat", "manual"] }).notNull(),
    /** User id in TicketYa of who typed it; null when it was loaded. */
    enteredBy: text("entered_by"),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("exchange_rate_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("exchange_rate_date_idx").on(t.tenantId, t.date).where(sql`${t.deletedAt} is null`),
    check("exchange_rate_value_check", sql`${t.buy} > 0 and ${t.sell} >= ${t.buy}`),
    check(
      "exchange_rate_source_check",
      sql`${t.source} in ('sunat', 'manual') and (${t.source} = 'manual') = (${t.enteredBy} is not null)`,
    ),
  ],
);
