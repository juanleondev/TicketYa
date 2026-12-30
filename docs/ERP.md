# TicketYa ERP: architecture, boundaries and decisions

The ERP handles products, customers, suppliers, purchases, stock, SUNAT
documents and despatch guides for a company with one or several branches. It
replaces SIEPERU at the first customer and uses TicketYa as its register.

It lives in this repository next to TicketYa, as separate apps with their own
database and deployments. TicketYa itself is described in [STACK.md](STACK.md).

> Status: being built. Paths below that do not exist yet say where the code goes.

## 1. Decisions

**Confirmed by the owner (2026-12-29)**

| Decision                                        | Consequence                                                                            |
| ----------------------------------------------- | -------------------------------------------------------------------------------------- |
| The ERP database is **Postgres on Neon**        | See [Why Postgres](#why-postgres-on-neon-and-not-d1). TicketYa stays on D1.            |
| **Several branches** per company from the start | Every operation stores its branch. Tests of anything kept per branch use at least two. |
| SIEPERU's **current data is migrated later**    | It does not hold up the build. Development and tests use sample data only.             |
| Documents go **straight to SUNAT**, no provider | We sign and send, behind one interface. See [erp/einvoicing.md](erp/einvoicing.md).    |
| **No data may be lost**; soft delete everywhere | See [No data loss](#5-no-data-loss).                                                   |

**Assumptions, not confirmed yet.** The code is built on them, so each says what
changes if the owner decides otherwise.

| Assumption                                                | If it changes                                                                                             |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Same repository** as TicketYa, separate apps            | The import boundary (section 3) lets the `erp-*` folders move out together with `packages/contracts`.     |
| **One sign-in** for both products                         | Only the session exchange (section 6) goes away; the ERP keeps its own roles and branch access.           |
| **Neon Free** at first                                    | Moving to a paid plan is a billing change, not a code change.                                             |
| **Same sale price in every branch**                       | The price is read in one place in the ERP. A price per branch needs a new version of the catalog message. |
| **Sale prices include IGV**, as the register charges them | The register would have to add the tax before it can sell.                                                |

Multi-tenancy is also assumed: `tenant_id` everywhere, one tenant at launch. A
tenant without the ERP sees TicketYa exactly as today.

### Why Postgres on Neon and not D1

Issuing a document reads the stock, decides, takes the next number and writes
the document, its lines, the stock movements and the balances. All of it must
happen in **one transaction with row locks**, or two users can sell the same unit
or take the same number. D1 only offers `batch()`: a fixed list of statements
sent at once, with no way to read, decide in code and write inside the same
transaction. Postgres also has exact decimals (`numeric`) and row locks.

TicketYa stays on D1: registers create their own ids and numbers, so it does not
need interactive transactions.

Neon Free gives 100 CU-hours a month per project, about 400 hours at 0.25 CU, and
suspends the database after 5 idle minutes. When the hours run out, the database
stays down until the next month or an upgrade. So **nothing may poll the database
around the clock**: scheduled work runs in opening hours or once at night.

## 2. Layout

```
 Register / admin panel                       ERP user
          │                                       │
   apps/web (:3000)                        apps/erp-web (:3001)
          │ service binding                       │ service binding
   apps/api (:8787) ◄── service bindings ──► apps/erp-api (:8788)
          │           ◄──     Queues     ──►      │ Hyperdrive (no cache)
   D1 (packages/db)                        Postgres on Neon (packages/erp-db)
                                                  │
                                                SUNAT
```

| Path                 | What goes there                                                                                |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| `apps/erp-web`       | ERP screens (Next.js on OpenNext), in Spanish. Proxies `/api/*` to `erp-api`, like `apps/web`. |
| `apps/erp-api`       | ERP endpoints, queue consumers, scheduled jobs and the SUNAT adapter (Hono).                   |
| `packages/erp-db`    | Postgres schema, migrations and the transaction and decimal helpers.                           |
| `packages/contracts` | Versioned messages between both products. Zod only: it knows nothing about either product.     |

Where does something new belong?

- **A table**: TicketYa's D1 if a register creates it while selling (sale note,
  cash movement, PIN, device). Postgres if it is about buying, stock, taxes or
  what customers and suppliers owe.
- **A screen**: `apps/web` if a seller uses it, or if it sets up registers and
  sellers. `apps/erp-web` for everything else the ERP owns.
- **An endpoint**: in the API that owns the table it writes.
- **Data crossing over**: a message in `packages/contracts`, never a shared table.

## 3. Who owns what

| TicketYa (D1)                                         | ERP (Postgres)                                                    |
| ----------------------------------------------------- | ----------------------------------------------------------------- |
| Users, sessions and which tenant they belong to       | ERP roles and the branches each user works in                     |
| Stores, registers, devices, sellers and PINs          | Company, branches, warehouses and SUNAT series                    |
| Sale notes, their numbers and payments                | Facturas, boletas, credit notes and despatch guides               |
| Cash movements                                        | Stock ledger, balances, transfers, counts, purchases, payables    |
| A **copy** of the catalog, to search and sell offline | Products, sale prices, costs, customers, suppliers, exchange rate |
| A **copy** of each document's status                  | The status itself, and the PDFs                                   |

Rules:

- Neither product reads the other's database. `erp-*` never imports `apps/api` or
  `packages/db`, nor the reverse. Both may import `packages/shared`,
  `packages/search`, `packages/contracts` and `packages/config`, which import neither product.
  `pnpm lint` checks it (`.github/scripts/check-boundaries.mjs`).
- **Costs never reach TicketYa**, not even in a field the register ignores.
- **Branch ↔ store.** A branch is the ERP's; a store is TicketYa's. The ERP branch
  records the id of its TicketYa store. Messages from TicketYa carry the store id;
  stock sent to TicketYa carries both, so TicketYa keeps no mapping.
- Shared by the whole company: products, customers, suppliers, costs, exchange
  rate. Kept per branch: stock, sales, documents, purchases received, guides, cash.

## 4. Message flow

| What                                            | Direction      | How                                                                                                                                                                                    |
| ----------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Products, prices, stock                         | ERP → TicketYa | TicketYa asks through a service binding: changes since a cursor, a full copy at night, and the current data of a product when it is opened                                             |
| Sale issued, sale voided, free-text item linked | TicketYa → ERP | `domain_event` outbox → Queue → ERP                                                                                                                                                    |
| Document status                                 | ERP → TicketYa | A method of `ErpService`, right after the ERP commits                                                                                                                                  |
| A boleta or factura to print                    | ERP → TicketYa | A method of `ErpCatalog`, from the register or the panel. The ERP saves that the customer got it, and it cannot be voided. A link for the customer counts too. A preview saves nothing |
| Receipt of a sale, void or link                 | ERP → TicketYa | A method of `ErpService`, right after the ERP commits                                                                                                                                  |
| Sales of some days, to compare them             | TicketYa → ERP | `ErpService.listSales`, when someone opens the daily check. Nothing is saved                                                                                                           |
| Receipt of a document status                    | TicketYa → ERP | The answer of that method                                                                                                                                                              |

- Every message has an id, a type, a version, the tenant and a time. A message
  built from an outbox row uses the row's id, so sending it again keeps the id
  and the time, which is when it happened, never when it is sent.
- Build messages with `createMessage` and read them with `parseMessage`, both from
  `@ticketya/contracts`. An unknown type or version means that the sender was deployed
  first: keep the message and try again, do not discard it. Tests of both products use
  the messages in `@ticketya/contracts/samples`.
- **Delivery is at least once and unordered.** The receiver stores the id in the
  same transaction as its effect and does not apply it twice. Repeats can also have
  different ids, so a sale is recorded once, and voided once unless the earlier void was refused.
- **One live document at most per sale note.** When a document may be replaced, for example
  after SUNAT rejects it, is decided in `docs/erp/einvoicing.md`.
- **Everything counts once.** Each unit moves stock once and each amount becomes debt or
  payment once, however many records mention it: the sale, its guides, its document and the
  one that replaces it. Tasks D2, D4, D6 and E3 design which record carries what.
- A void or a link that arrives before its sale is kept and applied when the sale arrives.
- **Older news never replaces newer.** Two different messages about the same thing can
  arrive in the wrong order: a document accepted, then pending; a free-text item linked to
  product B, then to A. The receiver keeps the revision or time of the last one it applied
  and ignores anything older. Changing or removing a link reverses the earlier stock
  movement. Voiding a sale also reverses the movements of its links, and adding, changing or
  removing a link of a voided sale moves no stock. The count rule below comes first in all of
  these.
- **The outbox guarantees delivery, not the queue.** Queues lose what they hold after 24
  hours on the Workers Free plan (14 days at most on Paid), dead-letter queues included.
  So an outbox row counts as delivered only when the other side **confirms** it with a
  receipt, not when it is queued. Rows without a receipt are sent again on their own, less
  and less often, until they get one, even weeks later. Both products send receipts. A
  receipt is not an outbox row and is never answered; a repeated message is always answered
  again, in case its receipt was lost.
- **How TicketYa sends** (`apps/api/src/services/erp-delivery.ts`): after each sync of a register and
  each void, once the answer has left, and every 10 minutes from the cron. Each event is reserved for
  5 minutes, queued, and only then marked in `published_at`; a crash in between repeats it with the
  same id. Without a receipt (`confirmed_at`) it is sent again after 1, 4, 16 and 64 hours and then
  every 7 days. If the queue refuses it, or the message cannot be built, after 5 minutes and up to
  every 6 hours. What the ERP's consumer gives up on goes to `ticketya-sales-dlq`, which TicketYa reads
  to show the failure (`delivery_error`); the event is still sent again on its own.
- **How the ERP receives** (`apps/erp-api/src/services/register-sales.ts`): each message is saved in
  `ticketya_message` and applied in one transaction, and then confirmed with `confirmMessages`. If TicketYa does not
  take the confirmation, the message comes again and only gets confirmed. One that cannot be saved, such as an unknown
  version or a business without its company in the ERP, is not confirmed: after 5 repeats it goes to TicketYa's dead letters.
- **Stock and document are separate steps.** A register sale always moves its own stock, with source `sale_note` and one
  movement per line. Its document, if it asks for one, is issued with `movesStock: false`. So a wrong RUC or a closed
  series delays the document and never the stock, and voiding that document does not bring the goods back: voiding the
  sale does.
- **The document asked for at the register** is issued after its stock is saved, with the day it is issued as its date
  and the exact total of the sale. What cannot be issued stays in the sale with its reason until someone fixes it. A void
  that comes before the document stops it for good.
- **A void that comes after the document** (`apps/erp-api/src/services/register-sale-follow.ts`) stays pending. Once SUNAT
  has accepted the document, the ERP issues its credit note by itself, and the goods come back when SUNAT accepts the
  note. If the document is rejected, voided or closed first, no note is needed. A partial credit note issued in the
  ERP does not void the sale, and what came back with it does not come back twice.
- **A sale that stands but whose document lost its validity** goes back to `to_invoice`, and waits for someone to issue
  another one. Its goods and its money do not move.
- **How the ERP tells the status of a document** (`apps/erp-api/src/services/register-sale-reports.ts`). The message has
  the whole state, so only the last one of each sale matters: `register_sale_report` has one row per sale, with its
  revision and the last one that TicketYa has. Triggers on `register_sale` and `sales_document` write it, whoever makes
  the change. There is no queue: the ERP calls `ErpService.saveDocumentStatuses` after saving, and the ids it answers are the
  receipt. What was not received is sent again after 5, 20, 80 and 320 minutes and then every 6 hours, by the next change
  of that business or by the scheduled run. TicketYa keeps the last status of each sale in `sale_document`.
  - The revision is the time in ms, or one more than the last, so it never goes back after restoring a backup.
  - The number goes as soon as the document is issued, before SUNAT answers. `pdfPath` and `qrText` are still null.
  - A document closed or voided in the ERP while its sale stands is `in_review`: the sale needs another one.
- A sale whose store has no branch is kept as `waiting`. Linking the store takes its stock, and the scheduled run looks for any left behind.
- Queues accept at most 128 KB per message. Instead of a larger one, such as a sale with hundreds of
  items, TicketYa queues a `message.large` with the same id, and the ERP asks for the whole message through the
  service binding (`readMessage`). From there on it is like any other.
- A message that cannot be processed never blocks the next one. The ERP keeps it in a
  review list with its reason and says so in the receipt. If the ERP or Neon is down, the
  sender still has the row, unconfirmed, and shows it.
- **Sales from before the ERP was enabled for their branch are not sent.** `domain_event`
  already holds every past sale of every tenant, never marked as published; sending those
  would take their stock out again. The cut-off uses the time TicketYa **received** the sale,
  not the register's clock. **Today the date is one for the whole business**
  (`tenant_settings.erp_enabled_at`), so all its stores start together; starting them on different
  days needs a date per store first. A sale received later but issued earlier is shown for someone to
  decide, never skipped in silence: it may have been offline, or that clock may be wrong.
  While it waits for that decision, its voids and links wait with it. In `domain_event`,
  `delivery_hold` is `skipped` for the first kind and `review` for the second. It becomes
  `left_out` if they decide not to send it, which they can change.
  A branch is enabled **before** its opening count starts, so that no sale falls in between.
- Voids and links of a sale left out for good are not sent, except the void of a sale the ERP
  issued a document for later: that void says so, and is applied to the document at once
  instead of waiting for the sale. Otherwise, TicketYa tells
  the user to enter the goods in the ERP if they came back after the opening count. A link
  needs nothing: those goods had left before it.
- **A count already includes every movement of goods that happened before it.** Whatever the
  ERP applies after a count (a late sale, a link, a void, a line solved in review) changes the
  counted balance only if the goods left or came back after the count, whenever the message
  arrived. The register's clock alone never decides that: doubtful cases are listed for
  someone to confirm. `moveStock` does the first part with the `occurredAt` it receives (see "Counts"
  in the [README](../apps/erp-api/README.md) of the API); whoever calls it finds the doubtful ones before.
- A sale line carries the ERP's product id (`product.external_id` in TicketYa). A line of a
  product that came from another source goes to the ERP's review list.
- **The catalog cursor is safe with concurrent writes.** In Postgres a change with a lower version can
  commit after a higher one was read, and would be skipped. Each row keeps the transaction that changed
  it last (`changed_xid`, written by a trigger). While an older transaction is still open, the ERP also
  answers where to start the next time (`resumeFrom`), so some products come twice and none is lost.
- **How TicketYa gets the catalog** (`ErpCatalog` in `apps/erp-api`, `erp-provider.ts` in `apps/api`).
  Every question wakes Neon, which must sleep while the store is closed, so TicketYa does not poll. After
  a change of a product, family, brand or unit, the ERP tells TicketYa (`catalogChanged`), and the next
  cron (every 10 minutes, from 6:00 to 23:00 in Lima) asks for what changed. At 23:30, when the backup
  wakes Neon anyway, it copies everything: that repairs a notice that was lost. After a failure the next
  sync is a full one. A change made outside the API, such as a script, arrives with the nightly copy or
  with "Sincronizar ahora".
- Costs never leave the ERP: they are not in the contract, and a change of cost is not even a change of
  the catalog. A product without a price, inactive or deleted is sent as not for sale.
- **Opening or scanning a product at a register** asks the ERP for its price and stock (`ErpCatalog.lookup`,
  `live-search.ts`), with the time limit and the fallback of Susii: 1.5 seconds, then the saved price with
  the stock unconfirmed. The register shows the stock of its own branch, the one linked to its store, and
  the other active branches below. Searching by text never asks the ERP. The stock is not in the copy, so a
  movement of stock wakes nobody. It is shown as unknown, not as 0, for services and for products that
  never had a movement.
- **A RUC or DNI typed at a register** brings its name from the ERP (`ErpCatalog.customerName`), while the name is empty
  and there is connection. It saves nothing, and the sale never waits for it. Each one wakes Neon, and may use one of
  the monthly requests of the [outside service](erp/lookups.md).
- A business that shares its catalog shows the others only its total stock, never its branches.
- A business has **one** source of its catalog. Choosing the ERP in Catálogo pauses the previous source
  only once the ERP has answered with everything, and its products are soft-deleted when that copy ends.
  What a paused source still had in the queue is dropped. Sale notes keep their own text and
  prices, and still point to the old products.
- A sale made at the register already happened: the ERP always accepts it, even if the
  balance goes negative. Blocking for lack of stock applies only to documents typed in the
  ERP.
- **No call between the two APIs may be reachable from the Internet**, in either direction,
  including the catalog and stock feed. Both have a `workers.dev` URL and both web apps
  forward `/api/*`, so what one product calls on the other is a method of a named
  `WorkerEntrypoint`, used only through the binding, never a Hono route. Each API binds to the other, so
  the first deploy of an environment takes an extra step: see "ERP deploys" in the README.
- Sale prices sent to the register have at most 2 decimals. The ERP rejects more when the
  price is saved, because the register would charge the rounded one.
- The amounts of a sale come from TicketYa in céntimos and are **not recomputed**
  by the ERP: rounding a line again could differ by a céntimo.

### When something is down

| Down                  | What still works                                                                                                 | What waits, and what recovers it                                                            |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Internet at the store | Selling from the register's copy, printing the sale note                                                         | Sale notes wait in the register's outbox. Documents are issued after reconnecting.          |
| TicketYa API          | The register sells as if it were offline                                                                         | The ERP answers 503: it cannot check any session                                            |
| ERP API               | Selling, searching the copy, everything in TicketYa                                                              | Live stock says "sin confirmar". Sales wait in the outbox and the queue.                    |
| Neon                  | The same as with the ERP down                                                                                    | ERP screens show an error; nothing is half written. Sales are sent again later.             |
| SUNAT                 | Everything except despatch guides: goods wait for SUNAT's acceptance. Documents get their number and stock moves | The document stays "pendiente" and is retried. Users are alerted before the legal deadline. |

The register never waits for the ERP to finish a sale.

## 5. No data loss

These rules apply to every ERP pull request.

- Every table has `created_at` and `updated_at`. Entities also have `deleted_at` and
  `deleted_by`: **deleting is always a soft delete**.
- One shared trigger function rejects `DELETE` and `TRUNCATE`. The migration that
  creates a table attaches it, and a test fails if any table lacks it.
- Ledgers (stock movements, audit log, send attempts) also reject `UPDATE`.
- Foreign keys are `on delete restrict`, never `cascade`.
- Unique keys of entities that can be soft-deleted are partial
  (`where deleted_at is null`), with two exceptions that are unique forever: series
  and numbers of the documents **we** issue, which are never reused, and keys a foreign key
  points to, such as `(tenant_id, id)`, because Postgres does not accept a partial index there.
- Voiding adds a reversing record. It never changes or removes the original.
- Migrations never drop a column or table that holds data.
- Tests create their own database and drop it, instead of deleting rows.
- TicketYa code touched for the ERP does not add hard deletes of business data.
- Our own daily backup, with a restore test, does not depend on the Neon plan.
- **Restoring a backup is more than loading it**, also when Neon's own history is used to go
  back in time. The procedure is in [erp/backups.md](erp/backups.md). It must guarantee:
  - Users get in only when it is finished.
  - No document number is used twice, and no sale gets a second document, debt or stock
    movement.
  - Every sale, void and link the ERP had confirmed since the backup **started** is received
    again.
  - Every document issued since then that SUNAT or TicketYa knows is back, with its effects.
  - Status revisions never go back, or TicketYa would ignore the news. The catalog is copied again.
  - Users know from what time to enter their own work again, and which documents not to.
- **Known limit for the owner to accept:** a daily backup can lose up to a day of what is
  typed only in the ERP, such as purchases, payments and counts. Neon's own history (6 hours
  on Free) is tried first. Losing less needs more frequent copies or a paid plan.

## 6. Sign-in shared by both products

TicketYa owns users and sessions (Better Auth). The question is how a browser
signed in at TicketYa becomes signed in at the ERP, which is another host.

Today both are on `*.jjleoncamilo.workers.dev`. The public suffix is `workers.dev`, so
`jjleoncamilo.workers.dev` counts as one site and browsers **do** accept a cookie for the
whole of it. Sharing one is possible, but not safe (checked in Chrome, 2026-12-29).

| Option                                                | workers.dev | Custom domain | Verdict                                                                                                                                                                                                                   |
| ----------------------------------------------------- | ----------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A.** One cookie for the parent domain               | Works       | Works         | **No.** Every Worker of the account would receive production sessions, including the previews of unreviewed pull requests, and staging and production would overwrite each other's cookie.                                |
| **B.** ERP under a path of TicketYa's host (`/erp`)   | Works       | Works         | Simple sign-in, but every ERP request goes through TicketYa's web Worker, both share one origin (a script injection in one reaches the other) and TicketYa's service worker, and they stop being independent deployments. |
| **C.** One-time code, exchanged between servers       | Works       | Works         | **Chosen.** Each host keeps its own cookie. Nothing changes with a custom domain except the configured URLs. It costs one table and three endpoints.                                                                      |
| **D.** Sign in again in the ERP with the same account | Works       | Works         | Not one sign-in. Useful only as a fallback.                                                                                                                                                                               |

How it works (C), built in task A6:

1. `erp-web` has no session and sends the browser to `erp-api`'s `/api/auth/login`, which sets a
   short-lived cookie with a random `state` and redirects to TicketYa's
   `/api/v1/erp/authorize?state=…`.
2. TicketYa sends the browser to `/login?next=…` if needed, picks a business of the user that
   has the ERP, the active one if possible (without any, it goes to the ERP's `/login?error=no-erp`,
   which explains it), stores the SHA-256 of a
   random code (one use, 60 seconds, tied to the user, the tenant and the TicketYa session) and
   redirects to the ERP's `/api/auth/callback`.
   **The callback URL comes from configuration (`ERP_APP_URL`), never from the request.**
3. The callback checks `state` against the cookie. If it does not match, it starts over once. `erp-api` redeems the code through the
   service binding, and TicketYa returns a new ERP session token, storing only its hash.
4. The token goes in a host-only cookie: `HttpOnly`, `Secure`, `SameSite=Lax`. This cookie and the
   `state` one have the `__Host-` prefix, and writes check `Origin`. Otherwise another Worker of
   the account, such as a preview, could plant its own cookies for the whole of
   `jjleoncamilo.workers.dev`, and `SameSite` does not separate hosts of one site.
5. On each request `erp-api` asks TicketYa, through the binding, who the token belongs to.
   **Nothing is cached**: it costs one D1 query, and signing out, leaving the business or losing a
   role counts from the next request. If it ever becomes slow, `resolveSession` is the one place to
   cache the answer, for 60 seconds at most.
6. Signing out of either product ends both sessions: if the ERP only dropped its cookie, the next
   person on that computer would be signed back in at step 1. "Salir" in the ERP ends the TicketYa
   session its own came from and then submits a form to TicketYa, which ends the one open in the
   browser at that moment, if it is another. TicketYa accepts that form only from the ERP's `Origin`.
   The ERP session has no life of its
   own: it works while the TicketYa session it came from does. Only TicketYa's pages extend that one, so
   someone who works only in the ERP signs in again every 7 days.

**Who may enter.** Four things are checked:

- The business has the ERP: `tenant_settings.erp_enabled_at` in D1. Off by default, and only set by
  hand (see the [README](../README.md#enable-the-erp-for-a-business)), because no screen of TicketYa
  belongs to us rather than to a business.
- The user belongs to the business in TicketYa.
- The user has a role in the ERP: `user_access` in Postgres. The owner of the business in TicketYa
  is always an owner in the ERP, so nobody can be locked out. Everyone else, admins of TicketYa
  included, has no access until an owner gives it.
- For anything kept per branch, the user works in that branch (`user_branch`), or has all of them. See
  "Access per branch" in the [README of the API](../apps/erp-api/README.md#access-per-branch).

**Credentials between the APIs.** What the ERP asks is a method of the `ErpService` entrypoint of
`apps/api`, declared in `@ticketya/contracts`. It is not a route, so the Internet cannot reach it.
Any Worker of the account could declare the same binding, so every call also carries
`ERP_SERVICE_SECRET`, a Worker secret with the same value on both sides. Without it, TicketYa
refuses every call.

Notes:

- TicketYa's own session cookie has the `__Host-` prefix too, because step 2 trusts it. With
  `__Secure-`, which it had before A6, another Worker of the account could plant it.
- `localhost:3000` and `localhost:3001` share cookies, because cookies ignore the port, so the ERP
  cookies have their own names. Local development is HTTP and uses no prefix.
- `apps/erp-api` binds to `apps/api`, and a binding needs its target to exist: deploy `apps/api`
  first. When `apps/api` also binds to `apps/erp-api`, the first deploy of an environment, and of
  each preview, will have to create one of them without its binding.

## 7. Technical conventions

- **Names and ports**: `@ticketya/erp-api` (:8788), `@ticketya/erp-web` (:3001),
  `@ticketya/erp-db`, `@ticketya/contracts`.
- **Database access**: Drizzle with `node-postgres` (`pg`) through the Hyperdrive binding
  `ERP_DB`, with **query caching disabled**: a cached balance or number would be wrong.
- **Ids**: UUIDv7. `tenant_id text` on every table. Parents have
  `unique (tenant_id, id)` and children reference `(tenant_id, parent_id)`, so a reference
  to another tenant's row is impossible. That does not protect reads: **every query filters
  by tenant**, and is tested with two tenants. Lists and pickers leave out deleted rows; the
  catalog feed, history and lookups by id include them, or a deleted product would stay on
  sale at the registers. A permission check never accepts a deleted row.
- **Amounts**: `numeric`, never floats. Totals have 2 decimals, unit prices and costs 7,
  quantities 4. Arithmetic goes through one shared decimal helper. Messages carry integer
  céntimos for amounts that come from TicketYa.
- **Transactions**: everything that touches stock, numbers or balances uses the transaction
  helper with row locks. Never read, change in memory and write back without a lock. Never
  call SUNAT or any other service inside a transaction.
- **Time**: timestamps are UTC. Document dates, exchange rates and reports use the day in
  Lima, with the helpers of `packages/shared/src/time.ts`: at 7 p.m. in Lima it is already
  tomorrow in UTC.
- **Repeats**: a write that a retry could duplicate accepts an idempotency key.
- **Errors**: `{ error }` in Spanish, with the status codes of
  [mvp-contract.md](mvp-contract.md). Every write leaves an audit row.
- **Language**: code, comments, commits and docs in English; screens in Spanish (Peru),
  with "tú".

## 8. Environments

| Resource   | dev                              | staging                  | production       |
| ---------- | -------------------------------- | ------------------------ | ---------------- |
| Workers    | `wrangler dev`                   | `ticketya-erp-*-staging` | `ticketya-erp-*` |
| Postgres   | Local Postgres 16 (compose file) | Neon, separate project   | Neon             |
| Hyperdrive | Local connection string          | `ERP_DB`                 | `ERP_DB`         |
| SUNAT      | Fake adapter                     | Beta service             | Production       |

Each product is deployed on its own, also to production: see "ERP deploys" in the
[README](../README.md), and [erp/go-live.md](erp/go-live.md) for the first time in production. A pull request that touches the ERP gets its own Workers and a branch of
the staging database. Neon's
hours are counted per project, so staging and previews must not share production's. Credentials
live only in Worker and GitHub secrets, except each company's certificate and SUNAT logins: they are stored per
tenant, encrypted with a key that is a Worker secret, so one company can never issue with
another's.

## 9. Glossary

| Term                 | Meaning                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| Factura              | Tax invoice to a customer with RUC, who can use its IGV as credit.                                  |
| Boleta               | Tax receipt to a final consumer.                                                                    |
| Nota de venta        | TicketYa's sale note. Not a tax document.                                                           |
| Nota de crédito      | Tax document that cancels or reduces a factura or boleta already issued.                            |
| Comunicación de baja | Notice to SUNAT that voids a document within the allowed deadline.                                  |
| Guía de remisión     | Despatch guide: must go with goods while they are moved.                                            |
| Kardex               | Every stock movement of a product in a warehouse, with its balance. Here, the stock ledger.         |
| IGV                  | Peruvian value-added tax.                                                                           |
| RUC / DNI            | Taxpayer number (11 digits) / national identity number (8 digits).                                  |
| SUNAT                | Peruvian tax authority.                                                                             |
| PSE                  | Company authorised to sign and send electronic documents to SUNAT for others. We do not use one.    |
| CDR                  | SUNAT's signed answer to a document: accepted, accepted with observations or rejected. Always kept. |
| Serie                | Prefix of a document number, such as `F001`. Each branch has its own.                               |
