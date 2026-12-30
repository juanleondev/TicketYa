import type { ErpService } from "@ticketya/contracts";
import type { Database } from "@ticketya/erp-db";
import type { BranchAccess } from "./lib/branch-access";
import type { SendJob } from "./lib/send-queue";
import type { Session } from "./lib/session";

/**
 * Worker bindings. Declared explicitly so the web app can import `AppType` without the API's
 * ambient types; `src/index.ts` asserts this stays in sync with `wrangler types`.
 */
export interface Bindings {
  /** Postgres on Neon through Hyperdrive, with query caching disabled. */
  ERP_DB: { connectionString: string };
  ERP_ENV: string;
  /** Queue of documents to send to SUNAT. Use it through `lib/send-queue.ts`. */
  ERP_SENDS: { sendBatch(messages: { body: SendJob; delaySeconds?: number }[]): Promise<unknown> };
  /** Of what anyone can open without a session, see `routes/public-documents.ts`. */
  ERP_PUBLIC_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
  /** `ErpService` of the TicketYa API. Use it through `lib/ticketya.ts`. */
  TICKETYA: ErpService;
  /** Secret shared with the TicketYa API. */
  ERP_SERVICE_SECRET?: string;
  /** Secret: 32 bytes in base64 that encrypt the secrets of each business, see `lib/secrets.ts`. */
  ERP_SECRETS_KEY?: string;
  /** Origin of the ERP web app: the only one that may write. */
  ERP_APP_URL: string;
  /** Origin of the TicketYa web app, where users sign in. */
  TICKETYA_APP_URL: string;
  /** `on` accepts development sessions. Only given on the command line, see `lib/session.ts`. */
  ERP_DEV_SESSIONS?: string;
  /** Secret: token of the RUC and DNI service, see `lib/document-lookup.ts`. */
  ERP_LOOKUP_TOKEN?: string;
  /** Secret: `on` lets production send to the real SUNAT, see `einvoicing/create.ts`. */
  ERP_SUNAT_PRODUCTION?: string;
  /** Secret: the same for despatch guides, which go to another service. */
  ERP_SUNAT_GUIDES_PRODUCTION?: string;
}

export interface AppEnv {
  Bindings: Bindings;
  Variables: {
    db: Database;
    /** Set by `requireSession` on every `/api/v1` route. */
    session: Session;
    /** Tenant of the session: every query filters by it. */
    tenantId: string;
    /** Branches of the session: every query of data kept per branch goes through it. */
    branches: BranchAccess;
  };
}
