import { createDb } from "@ticketya/erp-db";
import { Pool } from "pg";
import type { Bindings } from "../types";

/**
 * Database for one request, queue batch or scheduled run. Workers cannot share a connection
 * between requests; Hyperdrive keeps the real ones. Nothing connects until the first query.
 */
export function openDb(env: Bindings) {
  const pool = new Pool({ connectionString: env.ERP_DB.connectionString, max: 5, connectionTimeoutMillis: 10_000 });
  // Without a listener, a connection lost while idle would be an uncaught exception. Only the
  // message is logged: the error carries the client, with its password.
  let closing = false;
  pool.on("error", (error) => {
    // Workers also reports the sockets that `close` ends.
    if (!closing) console.error(`Idle connection lost: ${error.message}`);
  });
  const close = () => {
    closing = true;
    return pool.end();
  };
  return { db: createDb(pool), close };
}
