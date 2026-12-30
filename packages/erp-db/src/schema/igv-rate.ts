import { sql } from "drizzle-orm";
import { check, date, numeric, pgTable, uniqueIndex } from "drizzle-orm/pg-core";
import { id, softDelete, timestamps } from "./columns";
import { tenantId } from "./tenant";

/** IGV by date: a document uses the row with the latest `valid_from` up to its issue date. */
export const igvRate = pgTable(
  "igv_rate",
  {
    id: id(),
    tenantId: tenantId(),
    /** First day it applies, in Lima. */
    validFrom: date("valid_from").notNull(),
    /** `18.00` is 18%. */
    percentage: numeric("percentage", { precision: 4, scale: 2 }).notNull(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    uniqueIndex("igv_rate_valid_from_idx").on(t.tenantId, t.validFrom).where(sql`${t.deletedAt} is null`),
    check("igv_rate_percentage_check", sql`${t.percentage} >= 0`),
  ],
);
