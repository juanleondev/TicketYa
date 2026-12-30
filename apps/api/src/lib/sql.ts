import { type Column, type SQL, sql } from "drizzle-orm";

/**
 * `column = value` for a query that already looks rows up by a list of ids. Without table statistics
 * SQLite would rather use an index that starts with this column, and read every row of the tenant;
 * the `+` leaves the column out of that choice.
 */
export function filterOnly(column: Column, value: string): SQL {
  return sql`+${column} = ${value}`;
}
