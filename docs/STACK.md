# TicketYa — Stack Definition

TicketYa is a multi-tenant, offline-first point-of-sale web app focused on the
**seller's UX**: find any product fast (even without knowing its exact name),
add unlisted items as free text, and issue **sale notes** (pre-receipts, not
tax documents) that are later exported to Excel and, eventually, pushed to the
customer's ERP. The TicketYa ERP, in this same repository, is described in
[ERP.md](ERP.md).

Everything runs on Cloudflare, except a small agent installed at stores whose
catalog lives in an on-premise database.

## 1. Product scope

### MVP

1. **Catalog connectors** — import products from each store's existing system:
   - On-premise **SQL Server** (first customer) through a local agent.
   - **REST API** (second customer) through a server-side connector.
2. **Product search** — fuzzy local search (typos, partial words, SKU, barcode)
   plus semantic search ("llave del lavadero" → "grifo") when online.
3. **Free-text items** — the seller can type any name and price; the item is
   flagged as _unlisted_ so an admin can reconcile it with a real product later.
4. **Sale notes** — per-register series and sequential numbers, customer
   (optional DNI/RUC), seller, items, discounts, and one or more payment methods
   (recorded only; TicketYa does not charge).
5. **Printed ticket** — 58/80 mm thermal ticket via browser printing, with the
   tenant's logo and business data.
6. **Excel export** — from the admin panel, by date range, seller and status;
   exported notes are marked as such.
7. **Offline-first** — sales keep working with no internet and sync later.
8. **Cash movements** — sellers record cash put into (`float`, loan repayments)
   or taken out of a register (loans, expenses, owner withdrawals) with a fixed
   reason and a free note, offline like sale notes. Loans are tracked until
   paid back (partial repayments allowed). The admin panel shows the expected
   cash per register and Lima day (cash sales + ins − outs) and voids mistakes.

### Explicitly out of scope (MVP)

- SUNAT electronic invoicing. It stays outside TicketYa: the ERP in this
  repository handles it (see [ERP.md](ERP.md)).
- Charging payments / payment gateway integrations.
- Inventory and stock control (also the ERP's).
- Cash register opening/closing with a counted float (cash sessions, "arqueo"):
  phase 2, built on top of `cash_movement`. Cash movements alone are in scope.

### Next phases

- Connection to the TicketYa ERP: catalog, sales and document status
  ([ERP.md](ERP.md)).
- Public API + webhooks for third-party ERPs.
- Reconciliation workflow improvements, reports dashboard.
- PDF / WhatsApp sharing of sale notes.

## 2. Architecture overview

```
                ┌──────────────────────────── Cloudflare ────────────────────────────┐
 Seller tablet  │                                                                    │
 / PC (PWA)     │  apps/web (Next.js on Workers via OpenNext)                        │
 ┌──────────┐   │     │  same origin: /api/* routed to apps/api                       │
 │ Dexie DB │◄──┼─────┤                                                              │
 │ outbox   │   │  apps/api (Hono on Workers)                                        │
 │ search   │───┼──►  ├─ D1 (shared, tenant_id on every row) ── FTS5 search          │
 └──────────┘   │     ├─ R2 (logos, exports)                                         │
                │     ├─ KV (tenant config cache, rate limits)                       │
                │     ├─ Queues (catalog ingest, embeddings, exports, webhooks)      │
                │     ├─ Workers AI (embeddings) + Vectorize (semantic search)       │
                │     └─ Cron Triggers (REST connector polling, nightly full sync)   │
                └────────────────────────────────────▲───────────────────────────────┘
                                                     │ HTTPS push (outbound only)
                                    ┌────────────────┴──────────────┐
                                    │ apps/agent (store PC, Windows)│
                                    │ reads SQL Server, pushes deltas│
                                    └───────────────────────────────┘
```

## 3. Decisions

| Area                    | Decision                                                                                                                                                                          | Notes                                                                                                                                |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Tenancy                 | Multi-tenant SaaS, **single shared D1** with `tenant_id`                                                                                                                          | Mandatory tenant filter enforced in a Hono middleware + repository layer. D1 limit is 10 GB per database; partition later if needed. |
| Hierarchy               | Tenant → Store → Register (device) → User                                                                                                                                         | A register is a registered browser/device with its own note series.                                                                  |
| Frontend                | **Next.js** (App Router) deployed with **@opennextjs/cloudflare** on Workers                                                                                                      | Admin panel can use RSC/SSR; the POS screen is a client-side route with a service worker.                                            |
| Offline                 | **PWA** with a hand-written service worker (Serwist not adopted yet), **Dexie** (IndexedDB) local DB, custom **outbox** sync                                                      | Client-generated **UUIDv7** IDs make sync idempotent.                                                                                |
| Backend                 | **Hono** on Workers, **Hono RPC** for typed client                                                                                                                                | Zod validation via `@hono/zod-validator`.                                                                                            |
| Database                | **Cloudflare D1** + **Drizzle ORM** / drizzle-kit migrations                                                                                                                      | FTS5 virtual table for server-side product search.                                                                                   |
| Auth                    | **Better Auth** on Hono with D1/Drizzle adapter, organization plugin (= tenant), roles                                                                                            | Plus **cashier PIN** quick login on registered devices that works offline.                                                           |
| Search                  | Local fuzzy search (**Orama** or MiniSearch over Dexie) + semantic search (**Workers AI** multilingual embeddings, e.g. `@cf/baai/bge-m3`, + **Vectorize** namespaced per tenant) | Semantic search only online; results merged and ranked in the client.                                                                |
| Catalog sync            | Import into D1 and into each register's Dexie cache; **incremental every 5–15 min** + nightly full sync                                                                           | The POS searches this copy; where the source allows it (Susii), it confirms price and stock of an opened product (see the README).   |
| SQL Server connector    | **Local agent** in TypeScript compiled to a single Windows executable, running as a Windows service                                                                               | Outbound HTTPS only; no ports opened at the store.                                                                                   |
| REST connector          | Worker-side adapter triggered by **Cron Triggers**, processed via **Queues**                                                                                                      | One adapter per external API, behind a common interface.                                                                             |
| Files                   | **R2** for tenant logos and generated Excel files                                                                                                                                 | Signed/short-lived download URLs.                                                                                                    |
| Printing                | Browser printing (`window.print`) of an HTML ticket template; barcode scanner in keyboard mode                                                                                    | Zero install. ESC/POS or a print agent can come later.                                                                               |
| Payments                | Record only; **multiple payment methods per note**; methods configurable per tenant                                                                                               | Cash, Yape, Plin, card (external terminal), transfer, etc.                                                                           |
| Excel export            | Admin panel, by date range and store; sheets: notes, items, payments, cash movements, totals per store                                                                            | Generated in the API Worker (minimal fflate-based writer) and stored in R2; large ranges can move to Queues later.                   |
| Third-party ERP (later) | Public REST API with per-tenant API keys + **webhooks** delivered through Queues with retries                                                                                     | An events/outbox table is part of the MVP schema so this is additive.                                                                |
| Monorepo                | **pnpm workspaces + Turborepo**                                                                                                                                                   |                                                                                                                                      |
| UI                      | Tailwind CSS + **shadcn/ui**, TanStack Query                                                                                                                                      | Touch-first POS layout.                                                                                                              |
| Quality                 | **Biome**, TypeScript strict, **Vitest** (with `@cloudflare/vitest-plugin` for the API), **Playwright** for E2E                                                                   |                                                                                                                                      |
| CI/CD                   | **GitHub Actions** → Wrangler deploys to `staging` and `production` environments                                                                                                  | Preview deploys per PR for the web app.                                                                                              |
| Observability           | Workers Logs + Workers Analytics Engine for business metrics; Sentry optional                                                                                                     |                                                                                                                                      |

## 4. Monorepo layout

```
ticketya/
├─ apps/
│  ├─ web/        # Next.js (admin panel + POS PWA), OpenNext, Serwist, Dexie
│  ├─ api/        # Hono Worker: REST/RPC, sync, connectors, queues consumers, crons
│  └─ agent/      # Store-side agent: SQL Server → TicketYa ingest API
├─ packages/
│  ├─ db/         # Drizzle schema, migrations, seed
│  ├─ shared/     # Zod schemas, DTOs, money/number utils, sync protocol types
│  ├─ search/     # Normalization (accents, units, synonyms) shared by client & server
│  └─ config/     # tsconfig bases, Biome config
├─ docs/          # ERP.md covers apps/erp-*, packages/erp-db and packages/contracts
├─ turbo.json
└─ pnpm-workspace.yaml
```

`packages/search` matters: the same text normalization (lowercase, strip
accents, unit aliases like `1/2"` ↔ `media pulgada`, tenant synonyms) must run
in the browser and in the Worker so local and server rankings agree.

## 5. Data model (initial)

All tables carry `tenant_id`, `created_at`, `updated_at`; synced entities also
carry `deleted_at` (soft delete) and a monotonic `version` for pull cursors.
Money is stored as **integer céntimos** (PEN).

- `organization`, `member`, `user`, `session` — Better Auth tables (organization = tenant).
- `tenant_settings` — business name, RUC, address, phone, logo R2 key, ticket footer, ticket width, default currency.
- `store` — branch: name, own address and phone (null prints the business ones), `deleted_at` while deactivated.
- `register` — device registration, store, note series (e.g. `NV01`), last issued number.
- `cashier_pin` — user ↔ hashed PIN per tenant (synced to registered devices as a hash for offline login).
- `connector` — type (`sqlserver_agent` | `rest_api`), config (encrypted), schedule, agent token hash, status.
- `sync_run` — connector run log: started/finished, counts, errors.
- `product` — `external_id`, `connector_id`, `sku`, `barcode`, `alias`, `price_usd` (original price when the source is in dollars), `name`, `description`, `brand`, `category`, `unit`, `price`, `active`, `search_text`, `embedding_status`, `source_updated_at`.
- `product_fts` — FTS5 virtual table over normalized product text.
- `synonym` — tenant-defined search synonyms.
- `payment_method` — tenant-configurable methods.
- `customer` — optional; doc type (DNI/RUC/none), number, name.
- `sale_note` — UUIDv7 id, `store_id`, `register_id`, `series`, `number`, `seller_id`, customer snapshot, subtotal, discount, total, `status` (`issued` | `voided`), `issued_at` (device time), `received_at` (server time), `exported_at`.
- `sale_note_item` — `product_id` (nullable), description snapshot, qty, unit price, discount, line total, `is_unlisted`, `reconciled_product_id`, `reconciled_by`, `reconciled_at`.
- `sale_note_payment` — `payment_method_id`, amount, optional reference (e.g. Yape operation number).
- `export_batch` — filters, R2 key, row counts, requested by.
- `cash_movement` — UUIDv7 id, `store_id`, `register_id`, `user_id` (seller), `direction` (`in` | `out`), `reason` (`loan`, `expense`, `withdrawal`, `other_out` / `float`, `loan_repayment`, `other_in`), `amount` (positive céntimos), `counterparty`, `note`, `related_movement_id` (a repayment's loan), `status` (`active` | `voided`), `occurred_at` (device time), `received_at` (server time), void audit columns. Never edited.
- `domain_event` — outbox of business events (`sale_note.issued`, `sale_note.voided`, `cash_movement.recorded`, `cash_movement.voided`, …), for the TicketYa ERP ([ERP.md](ERP.md)) and future webhooks. Sales and voids of a business with the ERP are delivered through a queue; its delivery columns record each event's attempts, errors and receipt.
- `audit_log` — who did what, from which device.

### Numbering offline

Each register owns its own series (`NV01`, `NV02`, …) and assigns the next
number locally, so two offline registers can never collide. The server
validates `(tenant_id, series, number)` uniqueness and the device stores
`last_issued_number` durably in Dexie.

One register activated in a second device does repeat numbers, if the first
one had sales to send. The server keeps such a sale whole and apart
(`held_sale_note`): it counts nowhere until an administrator records it, with a
new number, or discards it in "Ventas por revisar".

## 6. Key flows

### Catalog sync — SQL Server (agent)

1. Admin creates a connector in the panel → gets a one-time **agent token**.
2. Agent is installed on the store PC (Windows service), configured with the
   SQL Server connection, a mapping query/view and the token.
3. Every 5–15 min it reads rows changed since the last checkpoint
   (`rowversion` or a modified-date column; full snapshot nightly to catch deletes),
   and `POST`s batches to `/v1/connectors/:id/ingest`.
4. The API enqueues batches → Queue consumer upserts into D1, refreshes FTS5,
   and enqueues embedding jobs only for products whose text changed.
5. Registers pull catalog deltas with `GET /api/v1/pos/catalog?cursor=…`.

### Catalog sync — REST API

Cron Trigger → connector adapter fetches pages (respecting rate limits) →
same ingest Queue as above. Each external API is an adapter implementing
`fetchChanges(since) → ProductInput[]`.

### Selling (online or offline)

1. Seller logs in with PIN on a registered device.
2. Searches locally (instant), optionally enriched with semantic results.
3. Adds catalog items or free-text items (name + price), sets quantities and discounts.
4. Records one or more payment methods, optional customer.
5. Note is written to Dexie with its series/number and appended to the outbox; ticket prints. A boleta or factura prints instead when there is connection: the register waits a few seconds for the ERP, without stopping the next sale. If the document does not come, the ticket prints and the document can be printed later from the history.
6. Sync pushes the outbox (`POST /api/v1/pos/sale-notes`, idempotent by note id) when online.

### Reconciliation and export

- Admin sees unlisted items, links them to catalog products (or confirms them as-is).
- Admin exports a date range to Excel; notes are marked `exported_at`. The
  file also lists the cash movements of the range ("Movimientos" sheet), which
  are never marked.

### Cash movements

1. The seller records an ingreso or salida on the register; it is written to
   Dexie and the outbox like a sale note and pushed with
   `POST /api/v1/pos/cash-movements` (idempotent by id).
2. A loan repayment points to its loan; the server rejects it when the loan is
   missing, voided or of another store, or when it exceeds what is still owed.
3. Registers get the store's open loans in the bootstrap (`openLoans`).
4. The admin panel lists movements, shows the daily expected cash per register
   (`GET /api/v1/admin/cash-movements/summary`) and voids wrong movements; a
   loan with active repayments is voided only after its repayments.

Known limits of phase 1:

- The POS "Caja de hoy" summary only counts the notes and movements recorded
  in that browser; the admin panel has the full figure per register.
- Voids do not change the totals of the POS: a sale note or movement voided by
  an admin keeps counting in "Caja de hoy" until there is a server-to-device
  sync. With connection, the history says which sale notes are void.
  A voided loan simply drops out of the bootstrap `openLoans`.
- Loans of other registers refresh with the bootstrap; an offline register
  sees the open loans it had cached plus its own.

## 7. Environments and Cloudflare resources

| Resource  | dev                    | staging                                        | production                                             |
| --------- | ---------------------- | ---------------------------------------------- | ------------------------------------------------------ |
| Workers   | `wrangler dev` (local) | `ticketya-web-staging`, `ticketya-api-staging` | `ticketya-web`, `ticketya-api`                         |
| D1        | local (Miniflare)      | `ticketya-staging`                             | `ticketya-prod`                                        |
| R2        | local                  | `ticketya-staging-assets`                      | `ticketya-assets`                                      |
| Queues    | local                  | `*-staging`                                    | `ingest`, `embeddings`, `exports`, `webhooks` (+ DLQs) |
| Vectorize | — / shared dev index   | `products-staging`                             | `products`                                             |
| KV        | local                  | `ticketya-staging-config`                      | `ticketya-config`                                      |

Secrets (Better Auth secret, connector encryption key) via `wrangler secret`.
Web and API share one domain (`app.<domain>` with `/api/*` routed to the API
Worker) so auth cookies stay first-party.

## 8. Risks and next steps

Carried over from the initial spikes, with their status after the MVP build:

1. **SQL Server driver in a compiled binary** — the agent already compiles to
   `ticketya-agent.exe` with `bun build --compile` (`mssql`). Still open: validate
   against the customer's SQL Server version and install the agent as a Windows
   service (NSSM or `node-windows`, not done yet). Fall back to Node SEA if Bun
   has gaps.
2. **OpenNext + PWA offline** — the service worker is hand-written
   (`apps/web/public/sw.js`, no build step) instead of Serwist, and it is
   registered only in production builds. Still open: confirm the POS route loads
   fully offline after the first visit on the real devices.
3. **Search quality in Spanish** — MiniSearch over the shared normalization
   (`packages/search`) and tenant synonyms, plus multilingual embeddings on the
   server, are in place. Still open: tune synonyms and ranking with real catalogs
   (hardware-store style names, units, abbreviations).
4. **Catalog size on device** — only the 300-product mock catalog has been
   exercised. Still open: measure Dexie storage and first sync time for the
   largest expected catalog; paginate the initial download if needed.
5. **Browser printing** — still open: verify the 58/80 mm ticket layout on the
   actual printers and the browsers the stores use.

Risks found while building the MVP:

6. **PIN hashes on devices** — offline unlock needs the PBKDF2 hashes on the
   device, so a lost or stolen device exposes them to offline guessing of short
   PINs (see the README). Options, roughly by cost: longer PINs, a per-device
   attempt limit, server-side verification when online. Decide before the
   production launch.
7. **Device token lifecycle** — the token lives in the browser's IndexedDB and
   is cut off by activating the register on another device. A deactivated register
   can only send what it already recorded, and ask which of its sales are void.
8. **Synchronous Excel export** — exports are built inside one Worker request.
   Large date ranges may hit Worker CPU or memory limits; move them to Queues
   (as planned above) when that happens.
9. **Catalog providers are snapshot-based** — `CatalogProvider.fetchProducts`
   returns the whole catalog in memory (the Susii adapter pages through it). Only the
   ERP has an incremental `fetchChanges`; the others need it, and rate limits, before large
   catalogs or the second customer go live.
10. **Semantic search backfill** — products indexed before the Vectorize index
    exists stay `pending` until their next change or a connector sync. Run a sync
    in each environment after creating the index.
11. **No custom domain** — staging and production are served on
    `*.jjleoncamilo.workers.dev`. Moving to a real domain means updating
    `APP_URL` and the web Worker routes (Better Auth cookies and trusted origins
    follow `APP_URL`, so existing sessions are lost on the switch).

## 9. Open questions

- Exact schema/views of the first customer's SQL Server and the second
  customer's REST API (fields for price, unit, barcode, change tracking).
- Do prices include IGV in the source systems? (Store it explicitly per tenant.)
- Should voiding a sale note require a supervisor PIN?
- Device types at the stores (Windows PC, Android tablet, iPad) — affects PWA
  install and storage limits.
