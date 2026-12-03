import type { Database } from "@ticketya/db";
import type { IngestBatch } from "@ticketya/shared";

/**
 * Worker bindings. Declared explicitly (instead of the wrangler-generated
 * global `Env`) so the web app can import `AppType` without the API's ambient
 * types; `src/index.ts` asserts this stays in sync with `wrangler types`.
 */
export interface Bindings {
  DB: D1Database;
  FILES: R2Bucket;
  CONFIG: KVNamespace;
  INGEST_QUEUE: Queue<IngestMessage>;
  APP_URL: string;
  /** Secret, set with `wrangler secret put` (or `.dev.vars` locally). */
  BETTER_AUTH_SECRET: string;
}

export interface AppEnv {
  Bindings: Bindings;
  Variables: {
    db: Database;
    userId: string;
    tenantId: string;
    /** Set by `requireAgent` on connector ingest routes. */
    connectorId: string;
  };
}

export interface IngestMessage {
  tenantId: string;
  connectorId: string;
  batch: IngestBatch;
}
