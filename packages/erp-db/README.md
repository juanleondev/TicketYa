# @ticketya/erp-db

Postgres schema, migrations and seed of the ERP. The database is on [Neon](https://neon.com);
TicketYa stays on D1 (`packages/db`) and neither package imports the other.

| Import                     | What it has                                                               |
| -------------------------- | ------------------------------------------------------------------------- |
| `@ticketya/erp-db`         | `createDb(pool)`, `schema` and the `Database` and `Transaction` types.    |
| `@ticketya/erp-db/decimal` | Exact arithmetic and rounding for `numeric` columns. Safe in the browser. |
| `@ticketya/erp-db/testing` | `createTestDatabase()`: a migrated database per test run. Node only.      |

## Local database

```sh
pnpm --filter @ticketya/erp-db db:up             # Postgres 16 in Docker, on 127.0.0.1:5432
pnpm --filter @ticketya/erp-db db:migrate:local  # creates the database when missing
pnpm --filter @ticketya/erp-db db:seed           # two invented businesses; can run again
```

`ERP_DATABASE_URL` replaces the default `postgres://erp:erp@127.0.0.1:5432/erp_dev`. Tests create
their own databases on the server of `ERP_TEST_DATABASE_URL` (by default the same one) and drop
them at the end; its user must be a superuser. Both variables only accept this machine.

## Rules

`test/rules.ts` checks them against the migrated database, so a new table cannot skip them:

- **No data is lost.** Every table rejects `DELETE` and `TRUNCATE`; ledgers also reject `UPDATE`.
  Entities have `deleted_at` and `deleted_by`. Foreign keys are `on delete restrict`.
- **Tenants never mix.** Every table has `tenant_id`. A parent has `unique (tenant_id, id)` and its
  children reference both columns.
- **Unique values of an entity** use a partial index (`where deleted_at is null`), except numbers
  that are never reused, listed in `NEVER_REUSED`.
- **Amounts are `numeric`**: `amount()` 2 decimals, `unitPrice()` 7, `quantity()` 4. Postgres
  returns them as strings; calculate with `decimal.ts`, never with `number`.

Migrations never drop tables or columns, delete rows or remove a trigger; a test reads the files
and has a list, `REVIEWED`, for the exceptions someone checked by hand.

## Add a table

1. Create `src/schema/<area>.ts` and add its line to `src/schema/index.ts`:

   ```ts
   export const product = pgTable(
     "product",
     {
       id: id(),
       tenantId: tenantId(), // from ./tenant
       familyId: uuid("family_id").notNull(),
       sku: text("sku").notNull(),
       cost: unitPrice("cost").notNull(),
       ...timestamps,
       ...softDelete,
     },
     (t) => [
       unique("product_tenant_id_key").on(t.tenantId, t.id),
       uniqueIndex("product_sku_idx")
         .on(t.tenantId, t.sku)
         .where(sql`${t.deletedAt} is null`),
       foreignKey({
         name: "product_family_fk",
         columns: [t.tenantId, t.familyId],
         foreignColumns: [family.tenantId, family.id],
       }).onDelete("restrict"),
     ],
   );
   ```

2. `pnpm --filter @ticketya/erp-db db:generate --name add_products`
3. Protect each new table at the end of the generated `.sql`:

   ```sql
   --> statement-breakpoint
   SELECT erp_protect_table('product');          -- entity
   --> statement-breakpoint
   SELECT erp_protect_ledger('stock_movement');  -- append-only
   ```

4. Run `pnpm --filter @ticketya/erp-db test`. Seed data goes in `src/seed/<area>.ts`.

A table that changes but is not an entity (a balance, for example) goes in `NO_SOFT_DELETE` of
`test/rules.ts`, with the reason. For SQL that Drizzle cannot generate, use `db:custom --name <name>`.

## Regenerate a migration after a conflict

Two branches with migrations always conflict in `migrations/meta/_journal.json`. Do not merge it by
hand: Drizzle skips a migration that is older than the last one applied. (`db:migrate:*` detects
this and stops.) Rebuild yours on top of the base branch instead:

```sh
git merge origin/main                                    # conflict in migrations/meta
git checkout origin/main -- packages/erp-db/migrations   # the base's journal and snapshots
# keep the hand-written SQL of your migration (erp_protect_*, backfills), then remove your
# <timestamp>_<name>.sql and meta/<timestamp>_snapshot.json
pnpm --filter @ticketya/erp-db db:generate --name <name>
# add the hand-written SQL to the new file
pnpm --filter @ticketya/erp-db test
```

Only do this with migrations that never reached staging or production. Locally, use a new database
name in `ERP_DATABASE_URL` if yours already has the old version.

## Back up and restore

`scripts/backup.ts` writes a dump with a fingerprint of every table, and restores it into an empty
database comparing them. It runs every night in GitHub Actions: see
[docs/erp/backups.md](../../docs/erp/backups.md). Its tests need `pg_dump` and are skipped without it,
except in CI.

## Neon: what the owner has to create

Nothing in the repository depends on Neon yet. Once, with the Neon account:

1. Two **projects**, `ticketya-erp-production` and `ticketya-erp-staging` (staging and previews), so
   tests never spend production hours. Postgres 16, the same region in both, the one closest to
   Peru (AWS São Paulo, `sa-east-1`).
2. In both, a **database** `erp`, compute fixed at 0.25 CU (minimum and maximum) and scale to zero on.
3. In both, a **role for the API** that cannot delete rows or change tables. In the SQL editor, with
   the database `erp` selected and the role that runs the migrations, before the first migration:

   ```sql
   CREATE ROLE erp_app LOGIN PASSWORD '<generated>';
   GRANT USAGE ON SCHEMA public TO erp_app;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO erp_app;
   ```

4. These **secrets**, never in the repository, ClickUp or a chat:

   | Secret                        | Where                           | Value                                                     |
   | ----------------------------- | ------------------------------- | --------------------------------------------------------- |
   | `ERP_DATABASE_URL_STAGING`    | GitHub environment `staging`    | Direct connection string (no `-pooler`) of the owner role |
   | `ERP_DATABASE_URL_PRODUCTION` | GitHub environment `production` | The same, of the production project                       |

   Previews need two more, listed in "ERP deploys" of the [main README](../../README.md).
   The API does not use these: it connects as `erp_app` through Hyperdrive.

Then `pnpm --filter @ticketya/erp-db db:migrate:staging` (or `:production`) applies the pending
migrations in one transaction, and does nothing when there are none.
