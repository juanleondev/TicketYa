# TicketYa

Multi-tenant, offline-first point of sale running on Cloudflare. Sellers find
products fast (or type free-text items) and issue sale notes that are later
exported to Excel and, eventually, sent to the customer's ERP.

See [docs/STACK.md](docs/STACK.md) for the architecture and decisions.
The MVP endpoint contract and code ownership live in
[docs/mvp-contract.md](docs/mvp-contract.md). The ERP that connects to it is
described in [docs/ERP.md](docs/ERP.md).

## Repository layout

| Path                 | What it is                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/web`           | Next.js app (admin panel + POS PWA) deployed to Workers with OpenNext. Proxies `/api/*` to the API Worker through a service binding. |
| `apps/api`           | Hono API Worker: Better Auth, admin and POS routes, connector ingest, Queue consumer, Cron Triggers and Excel exports.               |
| `apps/agent`         | Store-side agent that reads an on-premise SQL Server and pushes catalog changes. Compiled to a Windows `.exe` with Bun.              |
| `apps/erp-api`       | Hono API Worker of the ERP, on Postgres. See [its README](apps/erp-api/README.md).                                                   |
| `apps/erp-web`       | Next.js app of the ERP on OpenNext, on top of `erp-api`. See [its README](apps/erp-web/README.md).                                   |
| `packages/db`        | Drizzle schema for D1 and SQL migrations (including the FTS5 product index).                                                         |
| `packages/shared`    | Zod schemas, money helpers (integer céntimos), PIN hashing, IDs and the sync protocol.                                               |
| `packages/search`    | Text normalization shared by local (browser) and server search.                                                                      |
| `packages/contracts` | Versioned messages between TicketYa and the ERP, with samples for the tests of both.                                                 |
| `packages/erp-db`    | Postgres schema, migrations and seed of the ERP. See [its README](packages/erp-db/README.md).                                        |
| `packages/config`    | Shared `tsconfig` bases.                                                                                                             |

> **Next.js is pinned to `~16.4.6`.** Next 16.5 adds a dynamic `require()` of
> `functions-config-manifest.json` that `@opennextjs/cloudflare` 1.20 does not
> patch yet, so every page returns 500 on Workers. Upgrade only after OpenNext
> supports it and `test:e2e:prod` passes.

## Requirements

- Node.js 22 (`.nvmrc`) with Corepack enabled (`corepack enable`), which provides the pinned pnpm version.
- Bun, only to build the store agent.
- Docker (or any Postgres 16 on `127.0.0.1:5432`), only for the ERP: `pnpm --filter @ticketya/erp-db db:up`.
  `pnpm test` needs it running.
- A Cloudflare account is **not** needed for local development: D1, R2, KV and
  Queues run in Miniflare. Workers AI and Vectorize are only bound in staging
  and production (see [Semantic search](#semantic-search)).

## Getting started

```sh
pnpm install

# Local secret for Better Auth (any random string; `openssl rand -base64 32` works)
cp apps/api/.dev.vars.example apps/api/.dev.vars   # then set BETTER_AUTH_SECRET

# Create the local D1 database and apply the migrations in packages/db/migrations
pnpm --filter @ticketya/api db:migrate:local

# Run the API (:8787), the web app (:3000), the ERP API (:8788) and the ERP web app (:3001)
pnpm dev
```

`.dev.vars` is gitignored and holds only local secrets. The migration command
is idempotent: run it again after pulling new migrations.

The browser only talks to `:3000`; `/api/*` reaches the API Worker through the
`API` service binding. Open http://localhost:3000 for the admin panel and
http://localhost:3000/pos for the POS.

### First run (local)

1. **Sign up** at http://localhost:3000/login (email and password, at least 8
   characters).
2. **Onboarding** (`/onboarding`) asks for the business data. Submitting it creates the organization
   (the tenant), which becomes active. The API then creates the tenant settings, the store "Tienda principal", the register
   "Caja 1" with series `NV01`, the default payment methods (Efectivo, Yape,
   Plin, Tarjeta, Transferencia) and a mock catalog connector, "Catálogo de
   prueba". The first sync starts right away, so the POS has products without
   any further setup. Onboarding can only run once (409 afterwards).
3. **Catalog:** check `/admin/catalog`. The mock connector shows its last run
   and the products arrive through the Queue within a few seconds. A sync
   action re-runs the connector.
4. **Create a seller** in `/admin/team`: name and a 4 to 6 digit PIN. Sellers
   log in only on the POS with their PIN, so they do not need an account.
5. **Activate the device** in `/admin/registers`: "Activar este dispositivo"
   issues a device token for the register and saves it in the browser you are
   using (IndexedDB). Run this in the browser of the tablet or PC that will
   sell; the token is shown only once and is replaced if you activate again.
6. **Sell** at `/pos`: unlock with a seller's PIN, search or type a free-text
   item, add a payment method, confirm and print the ticket. Notes appear in
   the POS history and, once synced, in the admin panel home (`/admin`).
7. **Export** from `/admin/exports`: pick a date range (Lima days), store
   (when there are several), seller or status and download the `.xlsx`.

The POS keeps working without a connection: notes and the outbox live in
IndexedDB and are pushed to the API when it is reachable again.

### Testing the linked phone (local)

At the POS, payments with Yape, Plin or transfer can attach a photo of the payment proof,
taken on the register or with a phone linked through a QR code (`/c`). To use a real phone
on the same Wi-Fi network, create `apps/web/.env.local` with your computer's LAN IP
(`ipconfig getifaddr en0` on macOS) and restart `pnpm dev`:

```sh
DEV_ALLOWED_ORIGINS=192.168.0.10
NEXT_PUBLIC_COMPANION_ORIGIN=http://192.168.0.10:3000
```

Keep using the register at http://localhost:3000/pos; the QR code then points the phone to
`http://<LAN IP>:3000/c`.

## Catalog providers

Each `rest_api` connector stores `{ "provider": "<name>", "revision": <n> }`
in its config. The provider name selects a `CatalogProvider` in
`apps/api/src/connectors/index.ts`; an unknown name fails the run with
"Provider not configured".

- **Mock (`mock`)**: `apps/api/src/connectors/mock.ts` generates a
  deterministic hardware-store catalog of 300 products. The same `revision`
  always yields the same products. Each new revision (every manual or cron sync
  of the connector bumps it) changes about 5% of the prices and deactivates a few
  products, so incremental behaviour is visible while developing. The mock
  data is in English, as seed data.
- **REST API (second customer)**: add a file next to `mock.ts` that implements
  `fetchProducts(config) → ProductInput[]`, register it in the `providers`
  map and create a `rest_api` connector with that provider name. The Cron
  Trigger (every 10 minutes) syncs active REST connectors whose last sync is
  older than 10 minutes. `fetchProducts` returns a full snapshot; paginate
  inside the adapter and respect the vendor's rate limits. A source that knows
  what changed can also implement `fetchChanges`, as the ERP does.
- **ERP (`erp`)**: `apps/api/src/connectors/erp-provider.ts`, chosen in `/admin/catalog` ("Usar el
  catálogo del ERP") by a business that [has the ERP](#enable-the-erp-for-a-business). It replaces the
  previous source. Changes arrive in about 10 minutes and everything is copied again at night
  ([docs/ERP.md](docs/ERP.md), section 4). "Volver a usar" on a paused SQL Server agent goes back to it,
  with the products it had.
- **Susii (`susii`)**: `apps/api/src/connectors/susii.ts`, connected from
  `/admin/catalog` ("Conectar Susii"). It also confirms prices and stock live, see
  [Live search](#live-search).
- **SQL Server agent (first customer)**: the store agent reads the database
  and pushes batches to `/api/v1/connectors/:id/ingest`. The agent is outbound
  only and does not need any route into the Worker. Its queries map columns to
  `ProductInput` fields through their aliases.

Every provider ends in the same ingest queue, so the upsert, soft-delete and
embedding rules are shared. Products that did not change keep their version,
so registers only pull real changes.

## Live search

Registers search **their own copy of the catalog first**, so results show up while
typing, also offline. Online, Workers AI adds similar products ("Sugerido"). When the
tenant has an active Susii or ERP connector, the store's own system confirms what is sold:

1. Opening a product asks `POST /api/v1/pos/live-products` for its current price and
   stock, within the connector's `timeoutMs` (1.5 s by default). The product view shows
   the copy meanwhile, then says if it is in stock, sold out, or could not be confirmed.
   Stock is informative: the seller can still add the product.
2. A scanned code goes straight to the sale note, with its price confirmed the same way.
   After a failure, scans use the copy for 30 seconds instead of waiting again.
3. "Buscar en Susii" asks `GET /api/v1/pos/live-search?q=` for products the copy does
   not have yet. They are registered at once, so a sale note can reference them. The ERP is
   not searched: its new products reach the copy in minutes.

With the ERP, the product view shows the stock of the register's own branch and, below, that
of the other branches (see [docs/ERP.md](docs/ERP.md)).

Differences between Susii and the copy are sent to the ingest queue. Tenants
without a live source add products with one tap, without the product view.

### Other businesses

Two businesses can agree to see each other's products (`catalog_share`). An owner creates
a one-time code in Catálogo › Otros negocios, valid for 24 hours; the other owner enters
it, sees who sent it, and accepts. Either side can end it at any time. From then on, the
product view shows up to 3 products of each partner (`GET /api/v1/pos/products/:id/elsewhere`):

- `same`: equal barcode, or equal code plus a word of the name in common.
- `similar`: by meaning (Vectorize, cosine 0.7 or more) or most words of the name.

Name, brand, unit, sale price and stock are shared, never codes, ids, costs or sales. The
partner's own system confirms price and stock; sold out products are left out, and without
an answer the saved price is shown with "Stock sin confirmar".

Susii's API has no public documentation, so the admin picks the sale price and
stock fields from a sample of real products when connecting. The token is stored
encrypted (AES-GCM, key derived from `BETTER_AUTH_SECRET`): if that secret
changes, enter the token again. A preview copies the staging database but has its
own secret, so its Susii connector also asks for the token.

Prices in dollars are converted to soles with the exchange rate the admin sets in the
same dialog (`usdRate`), rounded to the céntimo. The product keeps the original price
in `priceUsd`, shown in the results and the cart; the sale note is always in soles.
Without a rate those products are not sold.

To develop without a Susii account, run `node apps/api/scripts/fake-susii.mjs`,
add `SUSII_API_URL=http://localhost:8799` to `apps/api/.dev.vars` and connect
with business `1` and token `demo-token`. The script header lists how to make it
slow, change prices or add products.

## Devices, sellers and PINs

- **Device token.** `POST /api/v1/admin/registers/:id/activate` returns 32
  random bytes (base64url). The server stores only its SHA-256 hash in
  `register.device_token_hash`; the POS sends the token as
  `Authorization: Bearer` on every device request. Re-activating a register
  replaces the hash, so the previous device gets 401. Inactive registers
  (`active = false`) can only send the notes, cash movements and vouchers they
  already recorded; everything else gets 403 and the POS stops selling.
- **Seller PIN.** A PIN is 4 to 6 digits. It is hashed with PBKDF2-SHA256
  (20,000 iterations, random salt) in `packages/shared` (`hashPin`,
  `verifyPin`) and stored as `pbkdf2$<iterations>$<salt>$<hash>`.
- **PIN hashes live on devices.** `GET /api/v1/pos/bootstrap` returns each
  seller's `pinHash`, and the POS keeps it in IndexedDB so it can verify PINs
  offline. This is a deliberate trade-off: unlocking works with no connection,
  but anyone who can read the device's IndexedDB can test PIN values offline
  against the hash. A 4-digit PIN has only 10,000 possibilities, so the PBKDF2
  cost (20,000 iterations) is the only brake. Each successful bootstrap replaces
  the cached hashes. Recommended: prefer 6-digit PINs for sellers who handle
  cash, activate the register of a lost device on another one to
  cut off its sync (deactivating the register only stops it from selling), and revisit the model
  before the public launch (see the risks in `docs/STACK.md`).

## Semantic search

Local fuzzy search (MiniSearch over IndexedDB) works everywhere. Semantic
search ("llave del lavadero" → "grifo") needs Workers AI and Vectorize, which
are bound only in the staging and production environments of
`apps/api/wrangler.jsonc`:

- `ai` binding `AI`: Workers AI, model `@cf/baai/bge-m3` (multilingual, 1024
  dimensions).
- `vectorize` binding `VECTORIZE`: index with 1024 dimensions and cosine
  metric. Vectors are stored in the tenant's namespace, with the product id as
  vector id.

Create the index once per environment, next to the D1, KV, R2 and Queue
resources in [Cloudflare setup](#cloudflare-setup-once-per-environment):

```sh
cd apps/api
npx wrangler vectorize create ticketya-products-staging --dimensions=1024 --metric=cosine
npx wrangler vectorize create ticketya-products --dimensions=1024 --metric=cosine   # production
```

Products are embedded after each ingest batch (at most 50 texts per Workers AI
call) and marked `done`. Products that were already in the catalog before the
index existed stay `pending` until their next change, so run a sync of each
connector after creating the index to backfill them. Without the bindings
(local dev, tests) products stay `pending`, `GET /api/v1/pos/search` answers
`available: false` and the POS uses local search only. Embedding failures are
logged and never fail the sync.

## Excel export

`POST /api/v1/admin/exports` builds an `.xlsx` synchronously in the API Worker
(`packages/shared/src/xlsx.ts`, a minimal writer on top of fflate), with the
sheets **Notas** (sale notes), **Ítems**, **Pagos** (payments) and **Movimientos**
(cash movements), plus **Resumen** (totals per store) for businesses with
several stores, with Spanish headers and Lima dates. The file is stored in R2 under
`tenants/<tenantId>/exports/<batchId>.xlsx`, and the matching notes are marked
with `exportedAt` and the batch id.
The filters are a Lima date range plus optional store, seller and status.
If no note or cash movement matches the filters the API answers 422 and creates no batch.
Downloads are served through `GET /api/v1/admin/exports/:id/download`.

Large ranges run inside a single Worker request; moving them to a Queue is a
later step if export times become a problem.

## Common tasks

| Command                                        | Description                                                                                                                  |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `pnpm lint` / `pnpm lint:fix`                  | Biome lint and format check (or fix).                                                                                        |
| `pnpm typecheck`                               | Generates Wrangler types and type-checks every package.                                                                      |
| `pnpm test`                                    | Unit tests; API tests run inside the Workers runtime (`@cloudflare/vitest-plugin`).                                          |
| `pnpm --filter @ticketya/web test:e2e`         | Playwright tests (desktop + tablet); starts the API and web app with their own local state in `apps/api/.wrangler/e2e`.      |
| `pnpm --filter @ticketya/web test:e2e:prod`    | Same suite against the OpenNext production build in workerd, plus `*.prod.spec.ts` (offline POS through the service worker). |
| `pnpm --filter @ticketya/db db:generate`       | Generate a migration after changing the Drizzle schema.                                                                      |
| `pnpm --filter @ticketya/api db:migrate:local` | Apply D1 migrations to the local database.                                                                                   |
| `pnpm --filter @ticketya/web preview`          | Build with OpenNext and run it in the Workers runtime locally.                                                               |
| `pnpm --filter @ticketya/agent build`          | Build `dist/ticketya-agent.exe` for Windows.                                                                                 |

## Cloudflare setup (once per environment)

```sh
cd apps/api
npx wrangler d1 create ticketya-staging
npx wrangler kv namespace create ticketya-staging-config
npx wrangler r2 bucket create ticketya-staging-files
npx wrangler queues create ticketya-ingest-staging
npx wrangler queues create ticketya-ingest-dlq-staging
../../.github/scripts/ensure-queues.sh staging   # sales for the ERP; every deploy runs it too
# Semantic search (Workers AI embeddings, @cf/baai/bge-m3), see the section above
npx wrangler vectorize create ticketya-products-staging --dimensions=1024 --metric=cosine
npx wrangler secret put BETTER_AUTH_SECRET --env staging
```

Both environments are already created and their IDs are in
`apps/api/wrangler.jsonc`; repeat these steps only for a new environment.
Bindings are not inherited by environments, so keep the top-level and `env`
blocks of `wrangler.jsonc` in sync.

## Environments and deploys

There is no custom domain yet, so both environments are served on the
account's `workers.dev` subdomain:

| Environment | Web app (`APP_URL`)                                   | Deployed by                                        |
| ----------- | ----------------------------------------------------- | -------------------------------------------------- |
| staging     | https://ticketya-web-staging.jjleoncamilo.workers.dev | Every push (merge) to `main` that changes TicketYa |
| production  | https://ticketya-web.jjleoncamilo.workers.dev         | Publishing a GitHub release with a `v*` tag        |

The **Deploy** workflow (`.github/workflows/deploy.yml`) applies the D1
migrations, creates the queues for the ERP if they are missing, deploys the API Worker and then the web Worker. To ship to
production, publish a release with a `v*` tag (for example
`gh release create v0.1.0 --generate-notes`); the workflow deploys that tag.
The GitHub `production` environment only accepts deployments from `v*` tags,
and `staging` only from `main`. Running the workflow manually redeploys `main`
to staging, whether something changed or not.

A merge deploys only what it affects: files of the app, of the workspace
packages it uses, or its dependencies in `pnpm-lock.yaml`. The comparison is with
the last commit deployed, not with the previous merge, so a cancelled or skipped
deploy is picked up by the next one. After a failed deploy, the next merge
deploys everything. The root `package.json`,
`pnpm-workspace.yaml`, `.nvmrc` and `turbo.json` affect everything.

Each GitHub environment needs two secrets: `CLOUDFLARE_ACCOUNT_ID` and
`CLOUDFLARE_API_TOKEN` (an account API token with Workers Scripts, D1, Workers
KV Storage, Workers R2 Storage, Queues and Vectorize edit permissions).
`BETTER_AUTH_SECRET` is a Worker secret, set once per environment with
`wrangler secret put BETTER_AUTH_SECRET --env <env>`.

When a custom domain is added, update `APP_URL` in `apps/api/wrangler.jsonc` (and the copies the ERP
sign-in uses: `TICKETYA_APP_URL` in `apps/erp-api`, `ERP_APP_URL` in both)
and add the `routes` entry to `apps/web/wrangler.jsonc`.

### ERP deploys

The whole order for the first time in production, with how to check each step and go back, is in
[docs/erp/go-live.md](docs/erp/go-live.md).

TicketYa and the ERP are deployed separately. **Deploy ERP**
(`.github/workflows/deploy-erp.yml`) applies the Postgres migrations and deploys
the ERP Workers:

| To         | TicketYa (`deploy.yml`)       | ERP (`deploy-erp.yml`)         |
| ---------- | ----------------------------- | ------------------------------ |
| staging    | A merge that changes TicketYa | A merge that changes the ERP   |
| production | A release with a `v*` tag     | A release with an `erp-v*` tag |

A merge that changes something both use, such as `packages/shared`, deploys both. To
ship the ERP to production:

```sh
gh release create erp-v0.1.0 --latest=false --generate-notes   # from the second one on, add --notes-start-tag erp-v<previous>
```

Until an environment has what the ERP needs, the workflow skips the deploy and
says what is missing, without failing. Setup, once:

1. Create the Neon projects and the secrets `ERP_DATABASE_URL_STAGING` and
   `ERP_DATABASE_URL_PRODUCTION` ([packages/erp-db](packages/erp-db/README.md)).
2. Create the Hyperdrive configurations and put their ids in
   `apps/erp-api/wrangler.jsonc` ([apps/erp-api](apps/erp-api/README.md)).
3. In the GitHub environment `production`, allow the tags `erp-v*` too
   (Settings › Environments › production › Deployment branches and tags).
4. For previews, add to the GitHub environment `preview` the secrets
   `NEON_PROJECT_ID` (the **staging** project) and `NEON_API_KEY` (a key limited
   to that project), and give `CLOUDFLARE_API_TOKEN` the Hyperdrive edit
   permission in the three environments.
5. Run **Deploy ERP** manually.
6. Deploy TicketYa again (run **Deploy** for staging, publish a release for production). Each API binds
   to the other, and Cloudflare refuses a binding to a Worker that does not exist, so TicketYa only
   binds to an ERP that is already there (`.github/scripts/bind-erp.sh`). Until then Catálogo does not
   offer the ERP as a source.

### Enable the ERP for a business

No business has the ERP until it is enabled by hand, with the id of its organization:

```sh
cd apps/api
npx wrangler d1 execute DB --remote --env staging \
  --command "UPDATE tenant_settings SET erp_enabled_at = unixepoch() * 1000 WHERE tenant_id = '<organization id>'"
```

Use `--local` instead of `--remote --env staging` in development, and `NULL` to turn it off, which
closes the ERP to everyone in the business until it is turned on again. No data is deleted. If the
business uses the ERP's catalog, connect Susii first: its registers would keep the products of the ERP,
and nobody could change a price.

From that moment TicketYa sends its sales and voids to the ERP. **Enable it before the opening stock
count starts**: sales received earlier are never sent. While it is off, sales wait or, if they are
new, are left out when it is turned on again, because the new time is the new cut-off.

`ERP_SERVICE_SECRET` lets the ERP API ask this one about users and sessions. Generate one value per
environment (`openssl rand -base64 32`) and set it in both `apps/api` and `apps/erp-api` with
`npx wrangler secret put ERP_SERVICE_SECRET --env <env>`. Without it only the ERP stops working.
`pnpm dev` passes a local one. How the sign-in works is in [docs/ERP.md](docs/ERP.md#6-sign-in-shared-by-both-products).

### Checks on pull requests

**Checks** (`.github/workflows/checks.yml`) runs `pnpm lint`, the types and tests
of the packages the pull request affects, and the ERP's end-to-end tests against
a real Postgres. `pnpm lint` also fails when TicketYa and the ERP import each
other ([docs/ERP.md](docs/ERP.md), section 3). It needs no secrets.

### Pull request previews

The **Preview** workflow (`.github/workflows/preview.yml`) gives every pull
request from this repository its own stack on `workers.dev`, so reviewers can
try the branch, including its API changes and migrations, without touching
staging:

| Resource   | Name                                                                           |
| ---------- | ------------------------------------------------------------------------------ |
| Web Worker | `ticketya-web-pr-<n>` (https://ticketya-web-pr-<n>.jjleoncamilo.workers.dev)   |
| API Worker | `ticketya-api-pr-<n>`                                                          |
| D1         | `ticketya-pr-<n>`                                                              |
| Queues     | `ticketya-ingest-pr-<n>`, `ticketya-sales-pr-<n>`, `ticketya-sales-dlq-pr-<n>` |

A new preview database starts as a copy of the staging data: the branch's
migrations create the schema and then the staging rows are imported, so you can
sign in with a staging user. Sessions, verification tokens and R2 files are not
copied, and the FTS5 index is rebuilt by the product triggers. If the copy fails
(for example, the branch drops a column staging still has), the preview starts
with an empty database and the job logs a warning. Exporting makes the staging
database unavailable for a few seconds.

Each push redeploys the stack and applies the branch's migrations, keeping the
preview's data. If the branch renamed or removed a migration the preview already
had, the database starts again from staging. The workflow
comments the URL on the PR. Closing the PR deletes the Workers, the database and
the queues. The R2 bucket `ticketya-preview-files` and the KV namespace
`ticketya-preview-config` are shared by all previews. Previews have no Workers
AI or Vectorize bindings, so the POS uses local search only. PRs from forks get
no preview because GitHub does not give them secrets.

`.github/scripts/preview-stack.sh` does the work: it creates the missing
resources, fills the placeholders of the `preview` env in both
`wrangler.jsonc` files and deploys, or deletes everything with `down`.

A pull request that touches the ERP or `packages/contracts` also gets an ERP
(the same workflow, after TicketYa's): Workers `ticketya-erp-*-pr-<n>`, a
Hyperdrive configuration `ticketya-erp-pr-<n>`, a queue `ticketya-erp-sends-pr-<n>` and a Neon branch `pr-<n>` of the
staging database, with its data. Every push copies staging again, so the preview
always shows what the merge will do to it and never keeps what was entered
before. All are deleted when the pull request is closed. Neon Free allows 10
branches per project, and Cloudflare Free 10 Hyperdrive configurations per
account. Before creating a branch, the job deletes the ones left by closed pull
requests; if there is still no room, it fails and lists them. On a bigger Neon
plan, raise the variable `NEON_BRANCH_LIMIT`.

One-time setup: create a GitHub environment named `preview` with the same two
secrets as staging (`CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`) and no
branch restriction.

## Store agent

1. Create a `sqlserver_agent` connector in `/admin/catalog`. The admin panel
   shows its agent token once; the API stores only its SHA-256 hash.
2. Copy `apps/agent/agent.config.example.json` to `agent.config.json` next to
   the executable and set `apiUrl`, `connectorId`, `token` and the SQL Server
   connection. Adjust the two queries: column aliases must match the
   `ProductInput` field names.
3. Run `ticketya-agent.exe agent.config.json`. The agent syncs every
   `intervalMinutes` and runs a full snapshot once a day after `fullSyncHour`.
   Installing it as a Windows service is still pending (see the risks in
   `docs/STACK.md`).

Keep `agent.config.json` and `agent.state.json` out of version control: they
contain the agent token and the database password.
