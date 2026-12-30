import type { ExtractTablesWithRelations } from "drizzle-orm";
import { drizzle, type NodePgDatabase, type NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgTransaction } from "drizzle-orm/pg-core";
import type { Pool } from "pg";
import * as schema from "./schema";

/**
 * Drizzle over a `pg` pool. Always a pool, never a single client: a transaction then has a
 * connection of its own and queries outside it cannot slip into it.
 */
export function createDb(pool: Pool): Database {
  return drizzle(pool, { schema });
}

export type Database = NodePgDatabase<typeof schema>;
export type Transaction = PgTransaction<NodePgQueryResultHKT, typeof schema, ExtractTablesWithRelations<typeof schema>>;
/** For a row whose id is needed before inserting it. */
export { uuidv7 as newId } from "uuidv7";
export { schema };
