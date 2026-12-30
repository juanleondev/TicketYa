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

There is no sign-in yet (task A6). In development, the session is a header with URI-encoded JSON:

```sh
SESSION=$(node -p 'encodeURIComponent(JSON.stringify({
  tenantId: "demo-ferreteria", user: { id: "u1", name: "Ana" }, roles: ["owner"] }))')
curl localhost:8788/api/v1/company -H "x-erp-dev-session: $SESSION"
```

Staging and production never accept it: it needs `ERP_ENV` "development" and a variable that only
`pnpm dev` and the tests pass on the command line. Until A6, their `/api/v1` answers 401.

## Endpoints

| Method | Path                            | Roles      | Notes                                                                                                          |
| ------ | ------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/health`                   | —          | Never touches the database, so monitors let Neon sleep. `?db=1` checks it, with a session (503 when it fails). |
| GET    | `/api/v1/me`                    | all        | The session: tenant, user and roles.                                                                           |
| GET    | `/api/v1/company`               | all        | 404 before it is created.                                                                                      |
| POST   | `/api/v1/company`               | owner      | 201, or 409 when it exists.                                                                                    |
| PATCH  | `/api/v1/company`               | owner      | Partial.                                                                                                       |
| GET    | `/api/v1/audit-log`             | owner      | Newest first. Filters `entity` and `entityId`; `page` and `pageSize`.                                          |
| GET    | `/api/v1/exchange-rates`        | all        | Newest first. `from`, `to`, `page`, `pageSize`.                                                                |
| GET    | `/api/v1/exchange-rates/:date`  | all        | The rate for a day, or the last one with a `notice`. See [exchange-rate.md](../../docs/erp/exchange-rate.md).  |
| PUT    | `/api/v1/exchange-rates/:date`  | accountant | Types or corrects a rate.                                                                                      |
| DELETE | `/api/v1/exchange-rates/:date`  | accountant | Soft delete.                                                                                                   |
| POST   | `/api/v1/parties/search`        | all        | Customers and suppliers. Words `q`, `role`, `page`, `pageSize`, in the body.                                   |
| POST   | `/api/v1/parties/lookup`        | all        | Data behind a RUC or DNI: `registered`, `found`, `not_found` or `unavailable`.                                 |
| POST   | `/api/v1/parties`               | all        | 409 when the document exists. Credit (`paymentTermDays`, `creditLimit`): owner and accountant.                 |
| GET    | `/api/v1/parties/:id`           | all        | With its delivery addresses. Also finds deleted ones (`deletedAt`).                                            |
| PATCH  | `/api/v1/parties/:id`           | all        | Partial; the document changes with `document`. `isSupplier: true` makes a customer a supplier too.             |
| DELETE | `/api/v1/parties/:id`           | accountant | Soft delete. 409 once it has operations.                                                                       |
| POST   | `/api/v1/parties/:id/addresses` | all        | Needs `Idempotency-Key`. `PATCH` and `DELETE` on `/:addressId`.                                                |

Errors are `{ "error": "<Spanish message>" }`: 400 invalid data, 401 no session, 403 wrong role,
404 not found in this tenant, 409 conflict or rows in use, 422 idempotency key used with other data.

## Add an area

One file of each kind per area, so branches rarely touch the same lines:

1. Tables and migration in `packages/erp-db` (see its README).
2. `src/schemas/<area>.ts`: Zod request and response schemas. The web app imports them from
   `@ticketya/erp-api/schemas/<area>`.
3. `src/services/<area>.ts`: queries and rules. Every query filters by `tenantId` and leaves out
   deleted rows.
4. `src/routes/<area>.ts`, plus its import and its `.route()` line in `src/app.ts`. Everything
   under `/v1` already needs a session; add `requireRole("sales")` where only some roles may enter
   (the owner always may).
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
- **Before a soft delete**, call `isReferenced` (`src/lib/references.ts`) if the row must stay while
  others use it: foreign keys do not see soft deletes. Whoever adds a reference reads the parent
  with `lockRow` in the same transaction, or it could end up pointing to a row just deleted.
- **Personal data never goes in a URL**, which Cloudflare logs: search with a `POST`. See
  [lookups.md](../../docs/erp/lookups.md).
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

The e2e suite starts the Worker on ports 8788 and 8798 (production configuration), which must be
free. Rows cannot be deleted, so every test uses its own tenant (`newTenantId()`).

## Scheduled work

`scheduled` in `src/index.ts` loads the exchange rate. `wrangler dev` does not run it by itself:
`curl localhost:8788/cdn-cgi/local/scheduled`.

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
