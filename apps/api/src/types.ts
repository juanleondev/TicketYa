import type { Message } from "@ticketya/contracts";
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
  /** Sales and voids for the ERP. */
  SALES_QUEUE: Queue<Message>;
  /** Names behind a RUC or DNI that each register asks for: the service behind it has a monthly quota. */
  CUSTOMER_NAME_LIMIT: RateLimit;
  /** Workers AI, only bound in staging/production (semantic search). */
  AI?: Ai;
  /** Product embeddings (1024 dims, cosine), only bound in staging/production. */
  VECTORIZE?: VectorizeIndex;
  APP_URL: string;
  /** Origin of the ERP web app, where a finished ERP sign-in returns. */
  ERP_APP_URL: string;
  /** Secret, set with `wrangler secret put` (or `.dev.vars` locally). */
  BETTER_AUTH_SECRET: string;
  /** Secret shared with the ERP API. Without it, `ErpService` refuses every call. */
  ERP_SERVICE_SECRET?: string;
  /**
   * The ERP API, only bound where it is deployed (see the README). It is an `ErpCatalog` of the
   * contracts: wrangler does not know its methods, so whoever calls it says so.
   */
  ERP_CATALOG?: object;
  /** Overrides the Susii API URL, only for local development and tests. */
  SUSII_API_URL?: string;
}

export interface AppEnv {
  Bindings: Bindings;
  Variables: {
    db: Database;
    tenantId: string;
    /** Set by `requireAdmin`. */
    userId: string;
    /** Set by `requireAdmin`: the signed-in user. */
    user: { id: string; name: string; email: string };
    /** Set by `requireAdmin`: Better Auth member role (`owner` or `admin`). */
    role: string;
    /** Set by `requireDevice`. */
    registerId: string;
    /** Set by `requireDevice`. */
    storeId: string;
    /** Set by `requireAgent` on connector ingest routes. */
    connectorId: string;
    /** Set by `requireCompanion`: the linked phone's `companion_link.id`. */
    companionLinkId: string;
    /** Set by `requireCompanion`: when the phone token expires. */
    companionExpiresAt: Date;
  };
}

export interface IngestMessage {
  tenantId: string;
  connectorId: string;
  /** Carries `index`/`totalBatches`, so the consumer knows when the whole run was processed. */
  batch: IngestBatch;
  /** A sync of a `rest_api` connector, and not the refresh of what a live search returned. */
  sync?: boolean;
  /** The owner went back to this source: its products return as they were. `batch` is empty and only names the run. */
  restore?: boolean;
}
