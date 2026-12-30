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
  tenantId: "demo-ferreteria", user: { id: "u1", name: "Ana" }, roles: ["owner"], branches: "all" }))')
curl localhost:8788/api/v1/company -H "x-erp-dev-session: $SESSION"
```

Staging and production never accept it: it needs `ERP_ENV` "development" and a variable that only
`pnpm dev` and the tests pass on the command line.

The web app also sends `x-erp-acting-as`, the user and tenant its screen was opened with (`actingAs`
in `src/lib/session.ts`). If the session is now another one, because of a sign-in in another tab, the
answer is 409 and nothing is read or saved.

### Sample data

To try it with the size of a real business, with `pnpm dev` running and `pnpm --filter @ticketya/erp-db db:migrate:local` done:

```sh
pnpm --filter @ticketya/erp-api sample-data      # less than a minute; --products 500 --sales 1000 is faster
```

It creates a new invented business and prints how to sign in: two branches with their store, register,
series and warehouse, 12,500 products and 60,000 sold lines. Registers sell from the ERP's catalog. Only
for this machine.

## Endpoints

| Method | Path                                              | Roles      | Notes                                                                                                                                                                                                                                                               |
| ------ | ------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/health`                                     | —          | Never touches the database, so monitors let Neon sleep. `?db=1` checks it, with a session (503 when it fails).                                                                                                                                                      |
| GET    | `/api/public-documents/:token`                    | —          | A sales document for its customer, with the token of its link: what the paper says, if SUNAT accepted it and its `hash`. Also `/xml` and `/logo`. 60 requests a minute for each address (429). 404 once the link is turned off, 409 when the document is not valid. |
| GET    | `/api/auth/login`                                 | —          | The browser navigates here to sign in; it ends at `/?signed-in=1`.                                                                                                                                                                                                  |
| GET    | `/api/auth/callback`                              | —          | Where TicketYa sends the browser back. To `/login?error=` `expired` or `unavailable` when it fails.                                                                                                                                                                 |
| GET    | `/api/auth/ticketya`                              | —          | To the admin panel of TicketYa.                                                                                                                                                                                                                                     |
| POST   | `/api/auth/sign-out`                              | —          | Ends the TicketYa session too. Can be repeated. The browser then posts a form to `next`.                                                                                                                                                                            |
| GET    | `/api/v1/me`                                      | all        | The session: tenant, user, roles and branches (`"all"` or their ids).                                                                                                                                                                                               |
| GET    | `/api/v1/company`                                 | all        | 404 before it is created.                                                                                                                                                                                                                                           |
| POST   | `/api/v1/company`                                 | owner      | 201, or 409 when it exists. Also creates its first branch, warehouse, series, IGV rate and units.                                                                                                                                                                   |
| PATCH  | `/api/v1/company`                                 | owner      | Partial. 409 to a new RUC once a document was issued.                                                                                                                                                                                                               |
| GET    | `/api/v1/company/logo`                            | all        | The file. `company.logoId` changes with it.                                                                                                                                                                                                                         |
| PUT    | `/api/v1/company/logo`                            | owner      | `{ contentType, data }`: PNG or JPEG in base64, 256 KB at most.                                                                                                                                                                                                     |
| DELETE | `/api/v1/company/logo`                            | owner      | Soft delete.                                                                                                                                                                                                                                                        |
| GET    | `/api/v1/sunat-account`                           | owner      | SOL user, validity of the certificate and its `problem`. Never a secret. 404 without one.                                                                                                                                                                           |
| PUT    | `/api/v1/sunat-account`                           | owner      | `{ certificate: { data, password }, sol: { user, password } }`: the PFX in base64, 64 KB at most. Later either one can go alone.                                                                                                                                    |
| DELETE | `/api/v1/sunat-account`                           | owner      | Soft delete. Nothing can be sent until there is a new one.                                                                                                                                                                                                          |
| GET    | `/api/v1/sunat-guide-account`                     | owner      | The `clientId` of the credentials of guides and its `problem`. Never the secret. 404 without them.                                                                                                                                                                  |
| PUT    | `/api/v1/sunat-guide-account`                     | owner      | `{ clientId, clientSecret }`, from SUNAT's SOL menu. Replaces the ones before.                                                                                                                                                                                      |
| DELETE | `/api/v1/sunat-guide-account`                     | owner      | Soft delete.                                                                                                                                                                                                                                                        |
| GET    | `/api/v1/branches`                                | all        | Active ones; all with `includeInactive=true`. Also `/branches/:id`.                                                                                                                                                                                                 |
| POST   | `/api/v1/branches`                                | owner      | Also creates its default warehouse and series.                                                                                                                                                                                                                      |
| PATCH  | `/api/v1/branches/:id`                            | owner      | Partial. `storeId` links a TicketYa store, only one branch each. `active: false` answers 409 for the last active one.                                                                                                                                               |
| GET    | `/api/v1/warehouses`                              | all        | Filter `branchId`; `includeInactive` as above.                                                                                                                                                                                                                      |
| POST   | `/api/v1/warehouses`                              | owner      | The branch never changes afterwards.                                                                                                                                                                                                                                |
| PATCH  | `/api/v1/warehouses/:id`                          | owner      | `isDefault: true` replaces the default of the branch, which cannot be deactivated.                                                                                                                                                                                  |
| GET    | `/api/v1/document-series`                         | all        | Filters as in warehouses. Only of the branches they read.                                                                                                                                                                                                           |
| POST   | `/api/v1/document-series`                         | owner      | One active series per branch and type. Unique in the company.                                                                                                                                                                                                       |
| PATCH  | `/api/v1/document-series/:id`                     | owner      | `nextNumber` and `active`. Once used, the number only goes up.                                                                                                                                                                                                      |
| DELETE | `/api/v1/document-series/:id`                     | owner      | Soft delete, only while unused. Creating it again restores it.                                                                                                                                                                                                      |
| GET    | `/api/v1/igv-rates`                               | all        | `current` is the one that applies today in Lima.                                                                                                                                                                                                                    |
| POST   | `/api/v1/igv-rates`                               | owner      | From today on: past days keep their rate.                                                                                                                                                                                                                           |
| DELETE | `/api/v1/igv-rates/:id`                           | owner      | Soft delete, until the day it starts.                                                                                                                                                                                                                               |
| GET    | `/api/v1/exchange-rates`                          | all        | Newest first. `from`, `to`, `page`, `pageSize`.                                                                                                                                                                                                                     |
| GET    | `/api/v1/exchange-rates/:date`                    | all        | The rate for a day, or the last one with a `notice`. See [exchange-rate.md](../../docs/erp/exchange-rate.md).                                                                                                                                                       |
| PUT    | `/api/v1/exchange-rates/:date`                    | accountant | Types or corrects a rate.                                                                                                                                                                                                                                           |
| DELETE | `/api/v1/exchange-rates/:date`                    | accountant | Soft delete.                                                                                                                                                                                                                                                        |
| POST   | `/api/v1/parties/search`                          | all        | Customers and suppliers. Words `q`, `role`, `page`, `pageSize`, in the body.                                                                                                                                                                                        |
| POST   | `/api/v1/parties/lookup`                          | all        | Data behind a RUC or DNI: `registered`, `found`, `not_found` or `unavailable`.                                                                                                                                                                                      |
| POST   | `/api/v1/parties`                                 | all        | 409 when the document exists. Credit (`paymentTermDays`, `creditLimit`): owner and accountant.                                                                                                                                                                      |
| GET    | `/api/v1/parties/:id`                             | all        | With its delivery addresses. Also finds deleted ones (`deletedAt`).                                                                                                                                                                                                 |
| PATCH  | `/api/v1/parties/:id`                             | all        | Partial; the document changes with `document`. `isSupplier: true` makes a customer a supplier too.                                                                                                                                                                  |
| DELETE | `/api/v1/parties/:id`                             | accountant | Soft delete. 409 once it has operations.                                                                                                                                                                                                                            |
| POST   | `/api/v1/parties/:id/addresses`                   | all        | Needs `Idempotency-Key`. `PATCH` and `DELETE` on `/:addressId`.                                                                                                                                                                                                     |
| GET    | `/api/v1/product-families`                        | all        | Also `/product-groups` (filter `familyId`), `/brands` and `/units`. Not paged.                                                                                                                                                                                      |
| POST   | the same four                                     | warehouse  | A group needs `familyId`; a unit, `sunatCode` (`SUNAT_UNITS`).                                                                                                                                                                                                      |
| PATCH  | the same, `/:id`                                  | warehouse  | Partial. A group never changes its family.                                                                                                                                                                                                                          |
| DELETE | the same, `/:id`                                  | warehouse  | Soft delete. 409 while something uses it.                                                                                                                                                                                                                           |
| GET    | `/api/v1/products`                                | all        | `q`, `familyId`, `groupId`, `brandId`, `supplierId`, `includeInactive`, `page`, `pageSize`; also `/:id`.                                                                                                                                                            |
| POST   | `/api/v1/products`                                | warehouse  | Needs `Idempotency-Key`. 409 when an active one has the `sku` or `barcode`.                                                                                                                                                                                         |
| POST   | `/api/v1/products/prices`                         | warehouse  | Up to 1000 at once, all or none. Needs `Idempotency-Key`. 409 when a `before` is not the current price.                                                                                                                                                             |
| PATCH  | `/api/v1/products/:id`                            | warehouse  | Partial. `active: false` deactivates it. 409 to a new unit once it has movements.                                                                                                                                                                                   |
| DELETE | `/api/v1/products/:id`                            | warehouse  | Soft delete. 409 once it has movements: deactivate it.                                                                                                                                                                                                              |
| GET    | `/api/v1/purchases`                               | warehouse  | Drafts first. `branchId`, `supplierId`, `status`, `currency`, `number`, `from`, `to`. Also `/:id`, and for the accountant.                                                                                                                                          |
| POST   | `/api/v1/purchases`                               | warehouse  | Needs `Idempotency-Key`. `draft: true` only keeps it. 409 when that document is already saved.                                                                                                                                                                      |
| PUT    | `/api/v1/purchases/:id`                           | warehouse  | Saves a draft again, whole, or registers it. 409 if its `updatedAt` is not the last one.                                                                                                                                                                            |
| DELETE | `/api/v1/purchases/:id`                           | warehouse  | Soft delete, only a draft.                                                                                                                                                                                                                                          |
| POST   | `/api/v1/purchases/:id/void`                      | warehouse  | `{ reason }`. Undoes stock, debt and last cost. `shortages`: what was already sold.                                                                                                                                                                                 |
| POST   | `/api/v1/purchases/:id/credit-notes`              | warehouse  | Goods returned to the supplier. Needs `Idempotency-Key`. 409 for more than what is left.                                                                                                                                                                            |
| POST   | `/api/v1/purchases/:id/credit-notes/:noteId/void` | warehouse  | `{ reason }`. The goods and the debt come back.                                                                                                                                                                                                                     |
| GET    | `/api/v1/payables`                                | warehouse  | Owed, the first due first, with `totals`. `status` (`open` by default), `branchId`, `supplierId`, `currency`, `dueTo`. And accountant.                                                                                                                              |
| GET    | `/api/v1/register-sales`                          | all        | Sales of the registers, newest first. `status`, `branchId`, `number`, `from`, `to`, `needsReview`, `awaitingDocument`. Also `/:id`.                                                                                                                                 |
| POST   | `/api/v1/register-sales/:id/retry`                | sales      | Takes the stock of a waiting one now. 409 when it does not wait, or its store still has no branch.                                                                                                                                                                  |
| POST   | `/api/v1/register-sales/:id/document`             | sales      | Issues the document it waits for, also with another `type` or `customerId`. Needs `Idempotency-Key`.                                                                                                                                                                |
| GET    | `/api/v1/sales-documents`                         | all        | With credit notes, newest first, and `totals`. By branch, type, status, customer, number, dates, `issuedBy`, `unpaid`, `affectedId`.                                                                                                                                |
| POST   | `/api/v1/sales-documents/search`                  | all        | The same with everything in the body, plus `q`: a number, or the name or document of the customer.                                                                                                                                                                  |
| GET    | `/api/v1/sales-documents/:id`                     | all        | One, with its lines, instalments, payments and the guides it invoices.                                                                                                                                                                                              |
| POST   | `/api/v1/sales-documents`                         | sales      | Issues a factura or a boleta, also of the lines of a guide. Needs `Idempotency-Key`. Warns in `shortages`, `notice`.                                                                                                                                                |
| POST   | the same, `/:id/credit-notes`                     | owner      | Credit note of an accepted one: all of it, a quantity or an amount by line. Needs `Idempotency-Key`.                                                                                                                                                                |
| GET    | `/api/v1/despatch-guides`                         | all        | Newest first. `branchId`, `recipientId`, `salesDocumentId`, `transferId`, `status`, `number`, `from`, `to`. Also `/:id`.                                                                                                                                            |
| POST   | `/api/v1/despatch-guides`                         | sales      | Issues a guide and takes the goods out. Needs `Idempotency-Key`. Warns in `shortages`. Also for the warehouse.                                                                                                                                                      |
| GET    | `/api/v1/carriers`                                | sales      | Also `/drivers` and `/vehicles`: saved to fill in guides. Not paged. Also for the warehouse, like the rest.                                                                                                                                                         |
| POST   | the same three                                    | sales      | With the fields of a guide. 409 if it repeats the RUC, the identity document or the plate.                                                                                                                                                                          |
| PATCH  | the same, `/:id`                                  | sales      | Partial. The `idType` and `idNumber` of a driver change together. `DELETE` is a soft delete, always allowed.                                                                                                                                                        |
| GET    | `/api/v1/collections`                             | sales      | Payments of credit sales. `branchId`, `customerId`, `method`, `status`, `from`, `to`. Also `/:id`, and for the accountant.                                                                                                                                          |
| POST   | `/api/v1/collections`                             | sales      | For one or several documents of a customer, branch and currency. Needs `Idempotency-Key`. 409 for more than what is owed.                                                                                                                                           |
| POST   | `/api/v1/collections/:id/void`                    | owner      | `{ reason }`. The documents owe again. Nothing is erased.                                                                                                                                                                                                           |
| GET    | `/api/v1/receivables/statement`                   | sales      | What a customer owed and what changed it, by currency. `customerId`, `branchId`, `from`, `to` (a year at most). Also for the accountant.                                                                                                                            |
| GET    | `/api/v1/receivables/aging`                       | sales      | What each customer owes today by days overdue, by currency. `status`, `branchId`, `customerId`, `currency`. Also for the accountant.                                                                                                                                |
| GET    | `/api/v1/stock`                                   | all        | By product and warehouse, in any branch. Filters of products, `branchId`, `warehouseId`, `level`.                                                                                                                                                                   |
| GET    | `/api/v1/stock/:id`                               | all        | The same of one product, by its id, also if it was deleted.                                                                                                                                                                                                         |
| GET    | `/api/v1/stock/movements`                         | all        | Newest first. `productId`, `branchId`, `warehouseId`, `sourceId`, `from`, `to`. Only of the branches they read.                                                                                                                                                     |
| GET    | `/api/v1/stock-adjustments`                       | all        | Only of the branches they read. Filter `branchId`. Also `/:id`, with its lines.                                                                                                                                                                                     |
| POST   | `/api/v1/stock-adjustments`                       | warehouse  | Needs `Idempotency-Key`, a `reason` and signed quantities. Never changed: correct it with the opposite one.                                                                                                                                                         |
| GET    | `/api/v1/stock-counts`                            | all        | Only of the branches they read. Filters `branchId` and `status`. `/:id` says how many are pending and differ.                                                                                                                                                       |
| GET    | `/api/v1/stock-counts/:id/lines`                  | all        | The products, with what was counted and expected. Filters `q` and `state`.                                                                                                                                                                                          |
| POST   | `/api/v1/stock-counts`                            | warehouse  | Starts one, of a warehouse or of a `familyId` in it. Needs `Idempotency-Key`.                                                                                                                                                                                       |
| PUT    | `/api/v1/stock-counts/:id/lines`                  | warehouse  | Needs `Idempotency-Key`. 500 products at most. `quantity: null` clears it. 412 if it had something else than `replaces`.                                                                                                                                            |
| POST   | `/api/v1/stock-counts/:id/import`                 | warehouse  | Needs `Idempotency-Key`. Rows of `code` and `quantity`, 5,000 at most. All or none: `problems` says which rows.                                                                                                                                                     |
| POST   | `…/:id/apply`, `…/:id/cancel`                     | warehouse  | Puts the differences in the stock, or gives up with a `reason`. 409 once it is closed.                                                                                                                                                                              |
| GET    | `/api/v1/stock-transfers`                         | branches   | Those that leave or go to their branches. Filters `branchId` (and `direction`), `status`, `withDifferences`.                                                                                                                                                        |
| GET    | `/api/v1/stock-transfers/:id`                     | branches   | With its lines: what was sent and what arrived.                                                                                                                                                                                                                     |
| POST   | `/api/v1/stock-transfers`                         | warehouse  | Sends, with its `guide` if asked. Needs `Idempotency-Key` and to work in the branch it leaves. Answers `shortages` too.                                                                                                                                             |
| POST   | `…/:id/guide`                                     | warehouse  | Its despatch guide, for one sent without it. Needs `Idempotency-Key`. 409 if it has one or is not on the road.                                                                                                                                                      |
| POST   | `…/:id/receive`                                   | warehouse  | Of the branch it goes to. Every line; a `note` if something differs. 409 if it is not on the road.                                                                                                                                                                  |
| POST   | `…/:id/cancel`                                    | warehouse  | Of the branch it left, with a `reason`: the goods go back. 409 if it is not on the road.                                                                                                                                                                            |
| GET    | `/api/v1/sales-documents/:id/deliveries`          | all        | Each time it was printed for the customer, oldest first. One that was given is credited, not voided.                                                                                                                                                                |
| POST   | `/api/v1/sales-documents/:id/deliveries`          | sales      | `{ method }`: `a4` or `80mm`. Before printing it. Needs `Idempotency-Key`. The accountant too. 409 when it is not valid any more.                                                                                                                                   |
| GET    | `/api/v1/sales-documents/:id/link`                | sales      | The link that works now, or null. The accountant too, like the next two.                                                                                                                                                                                            |
| POST   | `/api/v1/sales-documents/:id/link`                | sales      | Makes it: the page is `/d/<token>` of the web app. Counts as a delivery (`link`), with the same rules. 409 if it has one.                                                                                                                                           |
| DELETE | `/api/v1/sales-documents/:id/link`                | sales      | Turns it off for good: the next one has another token. 409 without one.                                                                                                                                                                                             |
| GET    | `/api/v1/sales-documents/:id/sending`             | sales      | Where it is with SUNAT: attempts, answers, last day and which files there are. The accountant too, like the next two.                                                                                                                                               |
| GET    | `/api/v1/sales-documents/:id/sending/xml`         | sales      | The signed file that SUNAT has, or else the last one sent. 404 before the first.                                                                                                                                                                                    |
| GET    | `/api/v1/sales-documents/:id/sending/cdr`         | sales      | The answer with which SUNAT accepted or rejected it, the zip as it came. 404 without.                                                                                                                                                                               |
| POST   | `/api/v1/sales-documents/:id/sending/retry`       | sales      | 202: tries now, with the same number. Also after fixing one in `needs_fix`. 409 when it is settled or the sending is paused.                                                                                                                                        |
| GET    | `/api/v1/sunat-attention`                         | all        | Sales documents SUNAT has not accepted, most urgent first, how many of each reason, and whether any is being sent.                                                                                                                                                  |
| GET    | `/api/v1/sunat-attention/days`                    | all        | Issued against accepted, by day. `branchId`, `from`, `to`; `page` and `pageSize`.                                                                                                                                                                                   |
| GET    | `/api/v1/sunat-sending`                           | owner      | Whether the sending is paused and why, and how many documents are unresolved.                                                                                                                                                                                       |
| POST   | `/api/v1/sunat-sending/resume`                    | owner      | Once the certificate or the SOL login works again. 409 when it is not paused.                                                                                                                                                                                       |
| GET    | `/api/v1/audit-log`                               | owner      | Newest first. Filters `entity`, `entityId` and the Lima days `from` and `to`; `page` and `pageSize`.                                                                                                                                                                |
| POST   | `/api/v1/audit-log/search`                        | owner      | The same with everything in the body, plus `q`: text in the values before or after.                                                                                                                                                                                 |
| GET    | `/api/v1/stores`                                  | owner      | TicketYa stores of the business, `active: false` ones too, to link each one to a branch.                                                                                                                                                                            |
| GET    | `/api/v1/users`                                   | owner      | People of the business in TicketYa, with their roles and branches. `isTenantOwner` ones cannot be changed.                                                                                                                                                          |
| GET    | `/api/v1/users/names`                             | all        | Id and name of the people of the business, to say who did something.                                                                                                                                                                                                |
| PUT    | `/api/v1/users/:userId/roles`                     | owner      | Replaces roles and, if sent, `branches` (ids or `"all"`). No roles: no access. 404 before the company exists.                                                                                                                                                       |

Errors are `{ "error": "<Spanish message>" }`: 400 invalid data, 401 no session, 403 wrong role,
no role at all or a branch that is not theirs, 404 not found in this tenant, 409 conflict or rows in use, 412 someone else changed it meanwhile, 422 idempotency key used with other data, 503 TicketYa does not answer.

## Add an area

One file of each kind per area, so branches rarely touch the same lines:

1. Tables and migration in `packages/erp-db` (see its README).
2. `src/schemas/<area>.ts`: Zod request and response schemas. The web app imports them from
   `@ticketya/erp-api/schemas/<area>`.
3. `src/services/<area>.ts`: queries and rules. Every query filters by `tenantId` and leaves out
   deleted rows.
4. `src/routes/<area>.ts`, plus its import and its `.route()` line in `src/app.ts`. Everything
   under `/v1` already needs a session; add `requireRole("sales")` where only some roles may enter
   (the owner always may). The accountant only reads and exports: never add it to a write. The only
   exceptions are exchange rates, credit terms, the deletion of customers and suppliers, and saving that a
   sales document was printed, in every branch.
5. `e2e/<area>.spec.ts`: success, invalid data, no session, wrong role, other tenant, not found,
   conflict, repeated request and, where it matters, concurrency.

`company` is a complete example.

## Write data

Every write goes through `write` (`src/lib/write.ts`):

```ts
.post("/", requireRole("warehouse"), validate("json", schema), async (c) => {
  const body = await write(
    c,
    async (w) => {
      // Of a branch; `lockRow(tx, table, tenantId, id)` for what the company shares.
      const before = await lockBranchRow(w, stock, id);
      // change it with `w.tx`
      await w.audit({ action: "stock.adjusted", entity: "stock", entityId: id, before, after });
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
- **Lock before you change.** Read stock, balances and numbers with `lockRow`, `lockRows` or
  `lockBranchRow`, never with a plain `select`.
- **It fails without an audit row.**
- **Before a soft delete**, call `isReferenced` (`src/lib/references.ts`) if the row must stay while
  others use it: foreign keys do not see soft deletes. Whoever adds a reference reads the parent
  with `lockRow` in the same transaction, or it could end up pointing to a row just deleted.
- **Personal data never goes in a URL**, which Cloudflare logs: search with a `POST`. See
  [lookups.md](../../docs/erp/lookups.md).
- A request with a **password** passes `hashKey: c.env.ERP_SECRETS_KEY` to `write`: a plain hash of it would let
  whoever has the database guess the password.
- **`Idempotency-Key`** (8 to 100 letters, digits, `-` or `_`; a UUID is fine): repeating the
  request returns the first answer, with `Idempotency-Replayed: true`, and changes nothing. Use
  `requireKey` when a retry would duplicate something. An error with `Idempotency-Not-Saved: true` means that
  nothing was saved with that key, so it is safe to correct the data and send it with another one. After a lost
  answer, an error without it proves nothing: repeat the same request.

### Access per branch

The role says what someone does; the branch, where. Whatever is kept per branch must check it:

1. Add `.use(requireBranch)` (`src/middleware/branch.ts`) first in the area's routes. It answers 403 to
   someone with a role and no branch.
2. **Read** with `c.get("branches").where(table.branchId, query.branchId)` in the `where` of every
   query. Without a branch in the query, it gives all the ones they read, so the total of "all branches"
   is the sum of each one. A row of another branch is not found.
3. **Create** with `holdActiveBranch(w, branchId)`, `holdActiveWarehouse(w, id)` or `takeNumber(w, …)`,
   and **change** a row with `lockBranchRow(w, table, id)`. They check that the user writes there.

The quantity in stock is the exception: everyone may know that another branch has it, to ask for a
transfer. Its movements and costs are not.

Forgetting it does not go unnoticed. `test/branch-access.test.ts` fails if an area neither has
`requireBranch` nor is listed as shared by the company, or if a service uses a table with a branch
without checking it. While running, a request that never checked one answers 500 and saves nothing.
None of them can tell a query that forgot the condition when another one of the same request had it, so
test every endpoint with `newBranchClient` (`e2e/helpers.ts`).

| Role                 | Reads              | Writes             |
| -------------------- | ------------------ | ------------------ |
| `owner`              | every branch       | every branch       |
| `sales`, `warehouse` | the branches given | the branches given |
| `accountant`         | every branch       | none (1)           |
| both kinds           | every branch       | the branches given |

(1) Except that a sales document was printed: whoever may read it may give it to the customer.

Nothing is cached: taking a branch away counts from the next request. Queues and scheduled jobs act for
the whole business: they pass `systemBranches()`.

### Branches

- What must stop a branch from being deactivated (pending documents) adds a check to
  `branchBlockers`; what is kept per warehouse (stock), to `warehouseBlockers`. Whatever creates
  that data calls `holdActiveBranch` or `holdActiveWarehouse` first, so nobody can deactivate them
  meanwhile. Both take the `w` of the write.
- The address of a branch is its own: the first one starts with the company's and does not follow it. But documents of the establishment `0000`, the fiscal address, print the company's.
- `takeNumber(w, branchId, type)` gives the next number of a document, inside the
  transaction that saves it. Nothing else may write `lastNumber`. A database trigger refuses to
  lower the numbers of a used series, delete it or move it.
- New series start at 1. A company that already issued `F001` in another system must use other
  series, or raise `nextNumber` once that system stops issuing with it. Otherwise it would repeat numbers that SUNAT already has.
- `findIgvRate(tx, tenantId, day)` gives the rate of an issue date. Save a copy in the document.

### Products

- Whatever moves stock or prints a product calls `holdProducts(tx, tenantId, ids)`
  (`src/services/products.ts`) first. It gives the products with their unit, in a fixed order, and nobody can
  change or delete them until the transaction ends. Document lines keep a copy of what they print.
- `recordLastCosts(w, costs)` is the only way to change a cost, for purchases. Hold the products
  with `lock: "no key update"` before it.
- The cost only goes to `COST_ROLES`. A new answer with products must build them with `getProduct` or
  `listProducts`, or leave the cost out. Purchases are the exception: the warehouse registers them, so it sees
  the costs of those of its branches.

### Stock

`src/services/stock.ts` is the only code that writes `stock_movement` (a ledger) and `stock_balance`
(their sum, saved with them); a test checks it. For purchases, sales, transfers, adjustments and counts:

```ts
const { shortages } = await moveStock(w, { type: "sales_document", id }, [
  { line: "1", productId, warehouseId, reason: "sale", quantity: "2" },
]);
await reverseStock(w, { type: "sales_document", id }); // when it is voided
```

- **Order of the locks**, the same everywhere so that nobody blocks anybody: the document being changed,
  products (`holdProducts`), its customer or supplier, warehouses with their branch, balances, and last the
  number (`takeNumber`). `moveStock` and `reverseStock` take products, warehouses and balances in that order.
  Call one of them, once, with all the lines. A purchase holds its products with
  `lock: "no key update"` before, because it also changes their cost.
- **The quantity is positive** and the reason says if it goes in or out. Only `adjustment` and `count` may
  be negative.
- **A line moves stock once**: the second time answers 409. Undoing a document twice moves nothing the
  second time; refusing a second void is up to the document. To undo only some lines, pass them:
  `reverseStock(w, source, ["2"])`, which answers 409 if they were already undone. A line that must move again later, such as an
  item linked to another product, needs another `line`.
- **A partial return is not a reversal** but a document of its own, with `sale_return` or `purchase_return` and
  the cost of the original movement. The ledger does not know how much was already returned, so its area
  checks it. It also refuses to void a document with returns, or undoes them first: `reverseStock` gives back
  all of the original, and those goods would come back twice.
- **Below zero** is allowed with a warning (`shortages`) unless the company turned `allowNegativeStock`
  off: then it answers 409. Counts, reversals and `alreadyHappened` (register sales) are never refused.
- `alreadyHappened` and reversals also accept a product, a warehouse or a branch that was deactivated since
  then. Everything else answers 409, except that what is left of a deactivated product can still be returned,
  transferred, adjusted and counted.
- A sale takes stock from the default warehouse of its own branch, never from another branch.
- A movement keeps a copy of the unit and the cost. The cost only goes to `COST_ROLES`.
- A new kind of document adds its name to `STOCK_SOURCES` (`packages/erp-db/src/stock.ts`); it needs
  no migration.
- **Read** it with `src/services/stock-reads.ts`. A document with a number adds itself to `DOCUMENTS` there, so
  that the kardex names it. The movements of a product in a warehouse are its kardex:
  `balance` is what was left after each one.
- Every day at 12:00 in Lima `checkStock` compares the balances with the movements. If they differ, the run
  fails and the log names the business, the product and the warehouse. Nothing is corrected by itself.

### Purchases

- A **draft** may be incomplete, moves nothing and can be changed or soft-deleted. Registering it saves the
  purchase, the stock, the last cost and the debt in one transaction. After that it never changes: a mistake is
  voided and typed again.
- **Amounts** come from `purchaseAmounts` (`src/schemas/purchases.ts`), which screens can use too:
  `base = sum(quantity × cost) − discount`, IGV over the lines that pay it, with the rate of the issue date.
  Exact, and rounded once at the end. A paper without tax value (`other`) has no IGV unless its lines say so.
  The discount is shared among the lines by their amount, so `netCostPen` and `netCostUsd` are what each unit
  really cost. Suppliers whose prices include IGV round in another way: `igv` takes the one printed on the
  document, up to 0.05 away from ours, so that the debt is exactly what the document says.
- **In dollars** it keeps the rate it used: the one typed, or the selling rate of the issue date.
- **The last cost** of a product is the net cost of its latest purchase that is not void, by issue date and then
  by when it was registered. An old document typed late does not change it, a void goes back to the previous
  one (or to none), and free goods do not count.
- **The debt** (`payable`) is due `paymentTermDays` after the issue date, also for cash purchases, because payments are
  not recorded yet. `src/services/payables.ts` is the only code that changes it, always with a row in
  `payable_movement`, a ledger. Lock the purchase first and then its debt.
- **A supplier credit note** (`src/services/supplier-credit-notes.ts`) returns goods of one purchase: out of its
  warehouse with the net cost they had, and off its debt. Never more than what was bought and not returned yet. Its
  amounts are the share of what it returns, or the ones printed on it (`base`, `igv`) up to 0.05 away. What it
  takes off the debt is its total, except for the cents of the rounding: the note that returns the last units that
  were paid for clears them. It does not change the last cost. A purchase with notes that are not void cannot be
  voided: goods that already left would leave again. Notes that only lower the price are not supported.
- Series and numbers of suppliers are saved always the same way (`f001-00012` is `F001-12`), so a repeated
  document is refused in every branch, drafts included.

### Sales documents

`issueSalesDocument(w, input, options)` (`src/services/sales-documents.ts`) is the only way to issue a factura
or a boleta: stock, number, document, lines and receivable in one transaction. `readSalesDocument` loads all of it.

- **It is born `pending`**, and that is the queue of the sending: nothing calls SUNAT inside the transaction.
  After that, only the sending, the voids and the credit notes change `status`. The states are in
  [einvoicing.md](../../docs/erp/einvoicing.md#4-provider-neutral-interface-d3-d4-d6).
- **It is never edited or deleted.** A trigger refuses to change any other column, and its lines are a ledger.
  A new column that must not change goes in that trigger too.
- **It always can be sent.** `toIssueRequest(saved)` builds the request from the copies saved, never
  from the customer or products of today, and issuing checks it with `issueRequestSchema` before the commit.
- **Amounts** come from the price with IGV. The base of the document is its total without IGV, and each line gets
  its part of it: see `src/lib/igv.ts`. Do not round lines on their own.
- `movesStock: false` is for goods that already left with something else, such as a guide. `soldAt` is for a sale
  made earlier, which nothing that changed since then can stop: the document has the date of today and keeps both.
- A line without a product is free text: with IGV, no stock, `needsReview` in the answer. A product in the unit
  `ZZ`, `HUR` or `DAY` is a service (`isServiceUnit`) and moves no stock either.
- A branch with documents that are not resolved cannot be deactivated.
- **Each document has one `receivable`.** A cash sale is born paid, by payments that add up to its total. A credit
  one has instalments that add up to it, within the days the customer has. `paid` is the sum of
  `receivable_payment`: whoever adds a payment locks the customer first and changes both.
- **The credit limit is of the whole company**, in soles: what the customer owes in every branch, each debt at the
  rate of its document. The customer stays locked until the commit, so two sales at once cannot both fit in it.

### Despatch guides

`issueDespatchGuide` (`src/services/despatch-guides.ts`) issues a sender's guide for a sale or another reason. It
works like a sales document: a number, copies of everything it prints, born `pending`, never edited or deleted.
**Nothing sends it yet.**

- **The goods leave the stock once.** A guide without a sales document takes them out, from the default warehouse of
  its branch. With `salesDocumentId` they already left with that factura or boleta, so the guide moves nothing, and all
  the guides of a document together cannot take more units of a product than it sold, nor than its credit notes
  left. Lines of free text are not compared. For goods that left with a sale of the register, say `movesStock: false`.
  For `other` reasons whoever issues it says it, and only the warehouse and the owner may take goods out that way.
- **Its factura or boleta names its lines** (`guide: { id, position }`, `src/services/guide-invoicing.ts`), all or a part
  of them, of one or several guides of the same customer. Those lines move no stock; the others of the document do.
  A factura made without naming the guide takes the goods out again.
  - Only a sale's guide that SUNAT accepted. `toInvoice` of each line is what is left: a document that no longer stands
    gives its units back, and so does an accepted credit note when the goods stayed with the customer.
  - Undoing that document returns no stock, because the goods left with the guide.
- **Between branches the guide belongs to a transfer** (`saveTransferGuide`), which moves the stock. Its recipient is the
  company itself, and it has at most one guide that stands. Cancelling the transfer cancels a guide that nobody sent;
  if SUNAT may have it, it must be voided there first.
- Saved carriers, drivers and vehicles (`src/services/transport.ts`) only fill in the form. The guide copies what is typed
  and does not point to them, so changing or deleting one changes no guide.
- Weight and packages are always asked for: there is no default.
- The freeze trigger covers every column except the state of the sending, also those added later.
- `toGuideRequest(saved)` builds what SUNAT gets, and issuing checks it before the commit.

**Transfers** (`src/services/stock-transfers.ts`) have two steps. Sending takes the goods out of the first
warehouse (`transfer_out`); while the status is `sent` they are on the road, in the balance of no warehouse. What is
in transit is the sum of the lines of those transfers. Receiving puts in the second one everything that was sent
(`transfer_in`), and the difference with what arrived is an `adjustment` there, with the same source and line. So a
transfer alone never changes the total of the company, transit included, and what was lost stays in sight. Whoever
sends works in the first branch and whoever receives in the second: neither needs access to the other. A warehouse
with a transfer on the road, from it or to it, cannot be deactivated.

### Credit notes

`issueCreditNote(w, affectedId, input)` (`src/services/credit-notes.ts`). It is a row of `sales_document` with its own
types, `affected_id`, a reason and an explanation, so it is numbered, frozen, read and sent like a sale.

- **Whatever reads `sales_document` must say what it does with a credit note**: its amounts are positive, it has no
  `receivable`, and `moves_stock` says whether the goods come back.
- **Nothing moves until SUNAT accepts it.** Then `settled` of its `Sendable` calls `applyCreditNote` in the transaction that marks it
  as `accepted`: the goods come back to the warehouse they left, at their cost, and the debt goes down. It does it
  once, however many times it is called: its row in `receivable_credit` says that it was done.
- The statement of the customer (`receivable-reports.ts`) shows it as a `credit`, on the day SUNAT accepted it.
- **What was already paid is not a debt**: it goes to `to_return`, money of the customer. Nothing records yet when it is
  given back. A collection of a document with money to return cannot be voided.
- **A sale that was cancelled**, with a document that SUNAT never took or that was voided, goes through `undoSale`,
  once, with its own row in `receivable_credit`. Refuse it before if the sale has credit notes. A rejected document is
  not a cancelled sale: if the sale stands, another document replaces it and nothing comes back.
- **It never credits more than the document has**, by line, counting its other notes that are accepted or not
  resolved yet. The document stays locked while it checks.
- `CREDIT_NOTE_REASONS` has the codes that can be issued, what each one credits and if the goods may come back.
  Whoever issues it always says whether they do.
  **Adjustments** (`src/services/stock-adjustments.ts`) are a ledger: one moves the stock when it is created and is
  never changed.

**Counts** (`src/services/stock-counts.ts`) stop nobody from selling. Each product is compared with the stock at the
moment it was counted (`countedAt`): the balance of now without the goods that moved after that. So a sale
during the count, before or after reaching the product, is not a difference. Only the differences enter the stock
(`count`), when the count is applied; what nobody counted stays as it is.

- **A difference is corrected once.** The same goods cannot be in two open counts of a warehouse, what another count
  corrected is not taken for goods that moved, and a counted product cannot be adjusted until its count is closed.
- **An applied count includes what moved before it, whenever it arrives.** A sale made offline before counting is
  recorded as always, with its `sale` movement, and next to it `moveStock` writes the opposite one with the reason
  `count`: the count had taken those goods for a difference. The balance does not change, and both stay in the history.
- **`occurredAt` decides that, so pass one only when it is sure.** The clock of a register may be on the wrong side of a
  count made at about that time: whoever receives its sales asks someone first.
- **What says a day without its hour asks**, only when someone counted one of its products at about that time: a
  purchase and a return to the supplier, on their day; a transfer that is received or cancelled, since it was sent.
  `movedBetween` answers 409 with the counts to ask about in `countedProducts`, until `seenIn` says which of them already
  included it. A product has two if one was applied and another is open: goods that only the second saw arrived between
  them. With the `countsSeen` of the 409, it asks again if someone counted meanwhile.
- A void says whether goods come back: with `neverMoved`, as a purchase, who counted after it had already seen
  the shelf without it.
- What someone typed late is refused if that product was counted later in another applied count, or if something without
  an exact hour was registered after `countedAt`.

### Register sales

`src/queues/sales.ts` reads the queue of TicketYa's sales and voids, and `src/services/register-sales.ts` is the only code that
writes them: `register_sale` has one row per sale note, with its lines in `register_sale_item`.

| `status`        | Means                                                                         |
| --------------- | ----------------------------------------------------------------------------- |
| `waiting`       | Saved, but its goods did not leave the stock. `waiting_reason` says why       |
| `to_invoice`    | Its goods left the stock of `branch_id`. It has no document                   |
| `invoiced`      | It has a document, in `document_id`                                           |
| `void_pending`  | Void in TicketYa, but its document is still valid. Its goods are still out    |
| `voided`        | Void in TicketYa, with its goods back                                         |
| `awaiting_sale` | Its void came first. When the sale comes, it is `voided` without moving stock |

- The first writer of a sale adds its row and everyone else locks it, so a sale and its void can come at once and in any order.
- A line without a product of the ERP has a `problem`: `free_text`, `other_catalog` or `unknown_product`, and moves no stock. The
  others move anyway, except services, which have a product and no `problem` but no stock either.
- The whole message, with the customer and the payments, is in the ledger `ticketya_message`.
- A sale without a branch is only for who reads every branch: nobody else knows if it is theirs. Linking its store gives it one,
  also when it was voided meanwhile.
- Nothing that changed since the sale stops it: stock below zero, a deleted product or a closed branch.
- **The document is another step** (`src/services/register-sale-documents.ts`), only for a sale that asked for one, after its stock
  is saved and confirmed. The sale stays locked, so it never has two documents, nor one after its void.
- What stops the document stays in `document_problem`, with its words in `document_problem_detail`. `customer` and `amounts` wait for
  someone; `other`, such as a branch without a series, is tried again by the scheduled run.
- Documents have no discounts yet, so each line carries the price that was really paid. If the total is not exactly that of
  the sale, or a line ends at S/ 0.00, nothing is issued.

Queues and scheduled jobs have no request: use `openDb`, `inTransaction`, `runOnce` and
`recordAudit` (with `userId: null`), and close the database at the end.

## Send to SUNAT

`src/einvoicing` builds, signs and sends documents. `createProvider` chooses who is on the other side:

| `ERP_ENV`                | Goes to                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| `development`, `preview` | A fake that calls nobody. `[sunat:rejected]` in a line gets a rejection                    |
| `staging`                | SUNAT's test service, always with its public test login. No tax value                      |
| `production`             | The real SUNAT, only if the secret `ERP_SUNAT_PRODUCTION` is `on`; if not, nothing is sent |

Despatch guides go to another service of SUNAT, with credentials of their own, and `createGuideProvider` chooses:
the fake in development and previews, and the real one only in production with **another** secret,
`ERP_SUNAT_GUIDES_PRODUCTION`. In staging nothing is sent: no test service was found for guides.

Set those secrets by hand the day the first business goes live, and nowhere else. The rules and what is
still not proven are in [`docs/erp/einvoicing.md`](../../docs/erp/einvoicing.md).

### The queue

Issuing leaves the document `pending` and a message in the queue `ERP_SENDS`. `dispatchDocument`
(`src/services/sunat-sending.ts`) takes it from there, and `src/einvoicing/sending.ts` has the rules, without database.

- **Postgres knows the state**, not the queue: a message only says "look at this document", so a repeated, late or lost one
  does no harm. `sales_document.send_next_at` is when to look again, or until when a worker holds it.
- **Nothing is sent without a trace**: the signed file (`sunat_file`) and the attempt (`sunat_attempt`) are saved before the
  call, and what came back, with SUNAT's receipt, in `sunat_answer`. The three are ledgers.
- Retries come after 1, 5, 15 and 60 minutes, then hourly from 7:00 to 22:00 in Lima. Each leaves a message with a delay, so
  nothing polls Neon. The scheduled run looks for documents whose message was lost.
- A problem of the account **pauses the whole business** (`sunat_pause`) until its owner resumes it.
- Whoever changes `status` from somewhere else locks the document, and sets `send_next_at` if it has to be sent.
- **Another kind of thing that goes to SUNAT** (a void, a guide) uses the same queue. Its table has `status`,
  `send_next_at` and `send_tries` with the same meaning, and `sunat_file` and `sunat_attempt` a column that points to it.
  Describe it as a `Sendable` (`src/services/sendable.ts`) and pass it to `dispatch`. A ticket that SUNAT gave is in
  `progress.past`, for `lookUp` to ask with it. Its messages (`SendJob`) must say of which kind they are, and `queue` in
  `src/index.ts` choose by it. Add it also to `findOverdue` and `wakeDocuments`. `sunat_pause` points to a sales document,
  so something that is about none, such as a guide between branches, first needs its own column there.
- To see each answer in development, write its tag in a line: `[sunat:rejected]`. The list is `FAKE_SCENARIOS`.

### Secrets of each business

The certificate, its private key, the SOL password and the secret of the guides are encrypted (AES-256-GCM,
`src/lib/secrets.ts`) before they reach the database, with the Worker secret `ERP_SECRETS_KEY`. Backups of the database do not have that key. Create one for each
environment and set it by hand:

```sh
openssl rand -base64 32 | npx wrangler secret put ERP_SECRETS_KEY --env <env>
```

**Keep a copy somewhere safe**: if it is lost or changed, every business must save its certificate, SOL login and credentials of guides again (`problem: "unreadable"`). Without it, saving
answers 503. `pnpm dev`, the tests and the previews pass their own.

## Tests

Both need the local Postgres. Each run creates its own database and drops it at the end.

```sh
pnpm --filter @ticketya/erp-api test                  # helpers, in Node
pnpm --filter @ticketya/erp-api test:e2e              # endpoints, against `wrangler dev`
pnpm --filter @ticketya/erp-api test:e2e company      # one area
```

The e2e suite starts the Worker on ports 8788 and 8798 (production configuration), the TicketYa
API on 8797 and a Worker made for the tests (`e2e/sunat`) on 8796; all must be free. Most specs use development sessions; for real ones, take `test` from
`e2e/ticketya.ts`, which creates accounts and businesses in TicketYa. Rows cannot be deleted, so every test uses its own tenant (`newTenantId()`).

## Scheduled work

`scheduled` in `src/index.ts` loads the exchange rate, sends the documents that were left behind, saves the alerts of those SUNAT has not accepted, takes the stock of the register sales that waited for a branch and, at 12:00 in Lima, checks the stock. `wrangler dev` does not
run it by itself: `curl localhost:8788/cdn-cgi/local/scheduled`. Add `?time=<milliseconds>`, at 17:00 UTC of
any day, to also check the stock.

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

The deploy creates the queues `ticketya-erp-sends`, `ticketya-sales` and `ticketya-sales-dlq` (with `-staging`) if they are missing.

Both environments also need the `ERP_SERVICE_SECRET` of their TicketYa API (see
[the main README](../../README.md#enable-the-erp-for-a-business)), and that API deployed first.
