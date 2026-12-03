# TicketYa

Multi-tenant, offline-first point of sale running on Cloudflare. Sellers find
products fast (or type free-text items) and issue sale notes that are later
exported to Excel and, eventually, sent to the customer's ERP.

See [docs/STACK.md](docs/STACK.md) for the architecture and decisions.

## Repository layout

| Path              | What it is                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/web`        | Next.js app (admin panel + POS PWA) deployed to Workers with OpenNext. Proxies `/api/*` to the API Worker through a service binding. |
| `apps/api`        | Hono API Worker: Better Auth, register sync, connector ingest, Queue consumer and Cron Triggers.                                     |
| `apps/agent`      | Store-side agent that reads an on-premise SQL Server and pushes catalog changes. Compiled to a Windows `.exe` with Bun.              |
| `packages/db`     | Drizzle schema for D1 and SQL migrations (including the FTS5 product index).                                                         |
| `packages/shared` | Zod schemas, money helpers (integer céntimos), IDs and the sync protocol.                                                            |
| `packages/search` | Text normalization shared by local (browser) and server search.                                                                      |
| `packages/config` | Shared `tsconfig` bases.                                                                                                             |

## Requirements

- Node.js 22 (`.nvmrc`) with Corepack enabled (`corepack enable`), which provides the pinned pnpm version.
- Bun, only to build the store agent.

## Getting started

```sh
pnpm install

# Local secret for Better Auth
cp apps/api/.dev.vars.example apps/api/.dev.vars   # then set BETTER_AUTH_SECRET

# Create the local D1 database
pnpm --filter @ticketya/api db:migrate:local

# Run the API (:8787) and the web app (:3000)
pnpm dev
```

Open http://localhost:3000/pos. The browser only talks to `:3000`; `/api/*`
reaches the API Worker through the `API` service binding.

## Common tasks

| Command                                  | Description                                                                         |
| ---------------------------------------- | ----------------------------------------------------------------------------------- |
| `pnpm lint` / `pnpm lint:fix`            | Biome lint and format check (or fix).                                               |
| `pnpm typecheck`                         | Generates Wrangler types and type-checks every package.                             |
| `pnpm test`                              | Unit tests; API tests run inside the Workers runtime (`@cloudflare/vitest-plugin`). |
| `pnpm --filter @ticketya/web test:e2e`   | Playwright tests (desktop + tablet).                                                |
| `pnpm --filter @ticketya/db db:generate` | Generate a migration after changing the Drizzle schema.                             |
| `pnpm --filter @ticketya/web preview`    | Build with OpenNext and run it in the Workers runtime locally.                      |
| `pnpm --filter @ticketya/agent build`    | Build `dist/ticketya-agent.exe` for Windows.                                        |

## Cloudflare setup (once per environment)

```sh
cd apps/api
npx wrangler d1 create ticketya-staging
npx wrangler kv namespace create ticketya-staging-config
npx wrangler r2 bucket create ticketya-staging-files
npx wrangler queues create ticketya-ingest-staging
npx wrangler queues create ticketya-ingest-dlq-staging
npx wrangler secret put BETTER_AUTH_SECRET --env staging
```

Put the returned IDs in `apps/api/wrangler.jsonc` (`REPLACE_WITH_*`), set the
real domains in `APP_URL` and the web Worker routes, and add
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as GitHub environment
secrets. Pushes to `main` deploy to staging; production is deployed manually
from the **Deploy** workflow.

## Store agent

1. Create a `sqlserver_agent` connector and store the SHA-256 hash of its token.
2. Copy `apps/agent/agent.config.example.json` to `agent.config.json` next to
   the executable and adjust the connection and the two queries (column aliases
   must match the `ProductInput` field names).
3. Run `ticketya-agent.exe agent.config.json` (installing it as a Windows
   service is still pending, see the risks in `docs/STACK.md`).
