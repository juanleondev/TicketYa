# @ticketya/erp-api

API Worker of the ERP: Hono on Cloudflare, Postgres on Neon through Hyperdrive. It follows
`apps/api` but shares no code, database or deployment with it. The schema and migrations are in
[`packages/erp-db`](../../packages/erp-db/README.md).

## Run it

```sh
pnpm --filter @ticketya/erp-db db:up             # Postgres in Docker
pnpm --filter @ticketya/erp-db db:migrate:local
pnpm --filter @ticketya/erp-db db:seed
pnpm --filter @ticketya/erp-api dev              # http://localhost:8788, also part of `pnpm dev`
```

With another local Postgres, copy `.env.example` to `.env`.

Users sign in with their TicketYa account: how it works is in
[docs/ERP.md](../../docs/ERP.md#6-sign-in-shared-by-both-products). It needs the TicketYa API
running and the ERP [enabled for the business](../../README.md#enable-the-erp-for-a-business). To
skip all that in development, send the session in a header, as URI-encoded JSON:

```sh
SESSION=$(node -p 'encodeURIComponent(JSON.stringify({
  tenantId: "demo-ferreteria", user: { id: "u1", name: "Ana" }, roles: ["owner"] }))')
curl localhost:8788/api/v1/company -H "x-erp-dev-session: $SESSION"
```

Staging and production never accept it: it needs `ERP_ENV` "development" and a variable that only
`pnpm dev` and the tests pass on the command line.

## Endpoints

| Method | Path                          | Roles | Notes                                                                                                          |
| ------ | ----------------------------- | ----- | -------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/health`                 | —     | Never touches the database, so monitors let Neon sleep. `?db=1` checks it, with a session (503 when it fails). |
| GET    | `/api/auth/login`             | —     | The browser navigates here to sign in; it ends at `/`.                                                         |
| GET    | `/api/auth/callback`          | —     | Where TicketYa sends the browser back. 400 when the sign-in expired or was started in another browser.         |
| POST   | `/api/auth/sign-out`          | —     | Ends the TicketYa session too. Can be repeated.                                                                |
| GET    | `/api/v1/me`                  | all   | The session: tenant, user and roles.                                                                           |
| GET    | `/api/v1/company`             | all   | 404 before it is created.                                                                                      |
| POST   | `/api/v1/company`             | owner | 201, or 409 when it exists.                                                                                    |
| PATCH  | `/api/v1/company`             | owner | Partial.                                                                                                       |
| GET    | `/api/v1/audit-log`           | owner | Newest first. Filters `entity` and `entityId`; `page` and `pageSize`.                                          |
| GET    | `/api/v1/users`               | owner | People of the business in TicketYa, with their roles here. `isTenantOwner` ones cannot be changed.             |
| PUT    | `/api/v1/users/:userId/roles` | owner | Replaces the roles; an empty list takes the access away. 404 before the company exists.                        |

Errors are `{ "error": "<Spanish message>" }`: 400 invalid data, 401 no session, 403 wrong role
or no role at all, 404 not found in this tenant, 409 conflict or rows in use, 422 idempotency key used with other data, 503 TicketYa does not answer.

## Add an area

One file of each kind per area, so branches rarely touch the same lines:

1. Tables and migration in `packages/erp-db` (see its README).
2. `src/schemas/<area>.ts`: Zod request and response schemas. The web app imports them from
   `@ticketya/erp-api/schemas/<area>`.
3. `src/services/<area>.ts`: queries and rules. Every query filters by `tenantId` and leaves out
   deleted rows.
4. `src/routes/<area>.ts`, plus its import and its `.route()` line in `src/app.ts`. Everything
   under `/v1` already needs a session; add `requireRole("sales")` where only some roles may enter
   (the owner always may). The accountant only reads and exports: never add it to a write.
5. `e2e/<area>.spec.ts`: success, invalid data, no session, wrong role, other tenant, not found,
   conflict, repeated request and, where it matters, concurrency.

`company` is a complete example.

## Write data

Every write goes through `write` (`src/lib/write.ts`):

```ts
.post("/", requireRole("warehouse"), validate("json", schema), async (c) => {
  const body = await write(
    c,
    async ({ tx, tenantId, audit }) => {
      const before = await lockRow(tx, stock, tenantId, id);
      // change it with `tx`
      await audit({ action: "stock.adjusted", entity: "stock", entityId: id, before, after });
      return { stock: after };
    },
    { requireKey: true },
  );
  return c.json(body, 201);
});
```

- It is **one transaction**: everything is saved, or nothing. It starts again after a deadlock, so
  only touch the database inside. Send messages after it returns. Call `write` once per request: a
  second call would find the key of the first one and do nothing.
- **Lock before you change.** Read stock, balances and numbers with `lockRow` or `lockRows`, never
  with a plain `select`.
- **It fails without an audit row.**
- **`Idempotency-Key`** (8 to 100 letters, digits, `-` or `_`; a UUID is fine): repeating the
  request returns the first answer, with `Idempotency-Replayed: true`, and changes nothing. Use
  `requireKey` when a retry would duplicate something.

Queues and scheduled jobs have no request: use `openDb`, `inTransaction`, `runOnce` and
`recordAudit` (with `userId: null`), and close the database at the end.

## Tests

Both need the local Postgres. Each run creates its own database and drops it at the end.

```sh
pnpm --filter @ticketya/erp-api test                  # helpers, in Node
pnpm --filter @ticketya/erp-api test:e2e              # endpoints, against `wrangler dev`
pnpm --filter @ticketya/erp-api test:e2e company      # one area
```

The e2e suite starts the Worker on ports 8788 and 8798 (production configuration) and the TicketYa
API on 8797; all must be free. Most specs use development sessions; for real ones, take `test` from
`e2e/ticketya.ts`, which creates accounts and businesses in TicketYa. Rows cannot be deleted, so every test uses its own tenant (`newTenantId()`).

## Staging and production

After creating the Neon projects and the `erp_app` role (see `packages/erp-db/README.md`), create
one Hyperdrive configuration for each, with the **direct** connection string of `erp_app`:

```sh
cd apps/erp-api
npx wrangler hyperdrive create ticketya-erp-staging --caching-disabled --connection-string="<staging>"
npx wrangler hyperdrive create ticketya-erp --caching-disabled --connection-string="<production>"
```

Replace `__ERP_STAGING_HYPERDRIVE_ID__` and `__ERP_PRODUCTION_HYPERDRIVE_ID__` in `wrangler.jsonc`
with the ids it prints (they are not secret). Caching must stay disabled: with it, stock and
numbering could be read up to a minute late. The connection string is stored only in Hyperdrive.

Both environments also need the `ERP_SERVICE_SECRET` of their TicketYa API (see
[the main README](../../README.md#enable-the-erp-for-a-business)), and that API deployed first.
