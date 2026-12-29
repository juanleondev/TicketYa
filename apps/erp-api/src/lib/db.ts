import { createDb } from "@ticketya/erp-db";
import { Pool } from "pg";
import type { Bindings } from "../types";

/**
 * Database for one request, queue batch or scheduled run. Workers cannot share a connection
 * between requests; Hyperdrive keeps the real ones. Nothing connects until the first query.
 */
export function openDb(env: Bindings) {
  const pool = new Pool({ connectionString: env.ERP_DB.connectionString, max: 5, connectionTimeoutMillis: 10_000 });
  // Without a listener, a lost connection would be an uncaught exception. Only the
  // message is logged: the error carries the client, with its password.
  let closing = false;
  const onError = (error: Error) => {
    // Workers also reports the sockets that `close` ends.
    if (!closing) console.error(`Connection lost: ${error.message}`);
  };
  pool.on("error", onError);
  // The pool only listens to idle clients, not to the ones inside a transaction.
  pool.on("connect", (client) => client.on("error", onError));
  const close = async () => {
    closing = true;
    // Drizzle never releases a client whose `begin` failed, and `end` would wait for it forever.
    await Promise.race([pool.end(), new Promise((resolve) => setTimeout(resolve, 5_000))]);
  };
  return { db: createDb(pool), close };
}
