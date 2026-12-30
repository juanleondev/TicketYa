# ERP backups

Every night a copy of the production database goes to a private R2 bucket. It does not depend on
Neon's plan, whose own history goes back only 6 hours on Free.

| When (Lima) | Workflow         | What it does                                                                                                      |
| ----------- | ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| 11:30 p.m.  | `erp-backup.yml` | Dumps, encrypts and uploads. Then downloads the file, restores it in a throwaway Postgres and compares every row. |
| 7:00 a.m.   | `erp-watch.yml`  | Warns if there is no copy from last night, or if Neon is at 80 % of its compute hours, storage or transfer.       |

- **30 daily copies** (`daily/`) and **12 monthly ones** (`monthly/`, the first good one of each month).
- **Encrypted with a public key** ([age](https://age-encryption.org)). Only the private key opens a
  copy, and it is not in GitHub or Cloudflare. **If the owner loses it, every copy is useless.**
- **Never in the repository or in GitHub artifacts**, which are public. The logs name tables, never
  rows or amounts.
- A lock on the bucket stops anyone with the workflow's credentials from deleting or replacing a copy.

## Alerts

A problem opens an issue in the repository, assigned to its owner, so GitHub sends an email. While
it lasts, each day adds a comment. The issue closes by itself when the problem is gone.

| Alert                             | What to do                                                                                                                                                                                                                                                              |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The backup failed, or is old      | Open the run linked in the issue, fix the cause and run **ERP backup** by hand (Actions › ERP backup › Run workflow).                                                                                                                                                   |
| Compute hours or transfer at 80 % | At 100 % Neon **stops the database** until the next month. Move the production project to the Launch plan (below), or find what keeps it awake. Each backup downloads the whole database, so about 160 MB of data already uses the 5 GB of transfer of Free in a month. |
| Storage at 80 %                   | At 100 % Neon rejects anything that needs more space, so nothing can be saved. Move to Launch. Never delete data to make room.                                                                                                                                          |

**Move to Launch**: Neon console › the organization › Billing › Change plan. No data moves and no
connection string changes. It has no monthly minimum: on 2026-12-29 it cost US$ 0.106 per compute
hour and US$ 0.35 per GB of storage a month. Then set the repository variables `NEON_LIMIT_CU_HOURS`,
`NEON_LIMIT_STORAGE_GB` and `NEON_LIMIT_TRANSFER_GB` to what you are willing to pay for.

**Known limit.** Both workflows run on GitHub's scheduler, which can run late and which GitHub turns
off after 60 days without activity in a public repository. If that happens nothing warns from here.
Before development stops, the ERP itself must show the age of the last copy.

**No scheduled job may query Neon every few minutes**, or the database never sleeps and the hours of
Free run out. The backup is the only one that wakes it up at night.

## Set it up

Until the GitHub environment `erp-backup` has settings, both workflows end with a notice. With only
some of them they fail, on purpose.

1. **Key.** On the owner's computer, outside the repository: `age-keygen -o erp-backup.key`. If the
   public key starts with `age1pq`, delete the file and add `-pq=false`: the workflow cannot use that
   kind. Keep the file in a password
   manager **and** on paper or a USB drive in a safe place. The line `public key: age1…` is not secret.
2. **Bucket**, private, with the copies locked while they must exist:

   ```sh
   npx wrangler r2 bucket create ticketya-erp-backups
   npx wrangler r2 bucket lifecycle add ticketya-erp-backups daily daily/ --expire-days 30
   npx wrangler r2 bucket lifecycle add ticketya-erp-backups monthly monthly/ --expire-days 366
   npx wrangler r2 bucket lock add ticketya-erp-backups daily daily/ --retention-days 29
   npx wrangler r2 bucket lock add ticketya-erp-backups monthly monthly/ --retention-days 365
   ```

3. **R2 credentials**: R2 › Manage API tokens › Object Read & Write, only for that bucket.
4. **Database role** that can only read, after the first migration. In the SQL editor of the production project, as the role that runs the
   migrations:

   ```sql
   CREATE ROLE erp_backup LOGIN PASSWORD '<generated>';
   GRANT USAGE ON SCHEMA public, drizzle TO erp_backup;
   GRANT SELECT ON ALL TABLES IN SCHEMA public, drizzle TO erp_backup;
   GRANT SELECT ON ALL SEQUENCES IN SCHEMA public, drizzle TO erp_backup;
   ALTER DEFAULT PRIVILEGES GRANT USAGE ON SCHEMAS TO erp_backup;
   ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO erp_backup;
   ALTER DEFAULT PRIVILEGES GRANT SELECT ON SEQUENCES TO erp_backup;
   ```

5. **GitHub environment `erp-backup`**, limited to the branch `main`:

   | Name                       | Kind     | Value                                                   |
   | -------------------------- | -------- | ------------------------------------------------------- |
   | `ERP_BACKUP_DATABASE_URL`  | Secret   | Direct connection string (no `-pooler`) of `erp_backup` |
   | `BACKUP_AGE_RECIPIENT`     | Variable | The public key, `age1…`                                 |
   | `BACKUP_S3_ENDPOINT`       | Secret   | `https://<account id>.r2.cloudflarestorage.com`         |
   | `BACKUP_BUCKET`            | Variable | `ticketya-erp-backups`                                  |
   | `BACKUP_ACCESS_KEY_ID`     | Secret   | From step 3                                             |
   | `BACKUP_SECRET_ACCESS_KEY` | Secret   | From step 3                                             |
   | `NEON_API_KEY`             | Secret   | Key limited to the production project                   |
   | `NEON_PROJECT_ID`          | Secret   | The production project                                  |

6. Create the repository variable `ERP_BACKUPS_EXPECTED` with the value `true`. From then on, an empty
   environment is a failure and not a notice.
7. Run **ERP backup** by hand, once normally and twice with **Fail on purpose**: the email must arrive,
   and the second failure must comment on the same issue. Then run it normally to close it.
8. **Restore that copy once with the real private key** (steps 2 to 4 below). The nightly check opens the
   file with a temporary key, so only this proves that the owner's key works.

## Restore

Loading and comparing a database of 518 MB (a million customers) took 11 seconds on 2026-12-30, on one
computer. Downloading, the network to Neon and the steps by hand take longer: plan for an hour.

First try Neon's own history (Restore, in its console) if the problem is less than 6 hours old: it
loses less. The rules of [After loading](#after-loading) apply to it too.

Never restore over the current database. Load the copy into a new one, check it, and only then
point the ERP to it. The damaged one stays, to look for what the copy does not have.

1. **Close the ERP.** Nobody may write while this goes on. As the owner role, make the damaged
   database read-only, then restart its compute in the Neon console so open connections notice:

   ```sql
   ALTER DATABASE <current database> SET default_transaction_read_only = on;
   ```

   Registers keep selling: their sales wait in TicketYa.

2. **Create a new database** in the production project, with the role `erp_app` and its permissions
   ([packages/erp-db](../../packages/erp-db/README.md#neon-what-the-owner-has-to-create)) and the role
   `erp_backup`. Do not run the migrations: the copy has them.
3. **Download and open the copy** (`aws` with the credentials of the bucket), in a folder outside the
   repository, which is public:

   ```sh
   mkdir ~/erp-restore && cd ~/erp-restore
   export AWS_ENDPOINT_URL=https://<account id>.r2.cloudflarestorage.com AWS_DEFAULT_REGION=auto
   aws s3 ls s3://ticketya-erp-backups/daily/
   aws s3 cp s3://ticketya-erp-backups/daily/<file>.tar.age .
   mkdir copy && age -d -i <path of erp-backup.key> <file>.tar.age | tar -C copy -x
   ```

4. **Load it**, from the repository and with the Postgres 16 client tools (`pg_restore --version`). It loads everything or nothing, and compares every table with what it held:

   ```sh
   ERP_RESTORE_DATABASE_URL='<direct connection string, owner role>' \
     pnpm --filter @ticketya/erp-db exec tsx scripts/backup.ts restore ~/erp-restore/copy
   ```

   It prints **when the copy started**, also in UTC. Everything after that moment is missing; write it down.

5. Apply the migrations that the copy lacks, from the code of the release in production:

   ```sh
   ERP_DATABASE_URL_PRODUCTION='<the new one, owner role>' pnpm --filter @ticketya/erp-db db:migrate:production
   ```

6. Do what [After loading](#after-loading) says.
7. **Open the ERP again.** Change `ERP_DATABASE_URL_PRODUCTION` and `ERP_BACKUP_DATABASE_URL` in GitHub to
   the new database. Then point the API to it, with the role `erp_app`; users get in with this step:

   ```sh
   npx wrangler hyperdrive update <id> --caching-disabled --connection-string='<the new one, role erp_app>'
   ```

8. When SUNAT has answered (Comprobantes), run `after-restore typed --apply` once more if it left any credit note.
9. Tell the users the time of the copy: what they typed only in the ERP after it must be typed again (products, customers, purchases,
   payments, adjustments, voids), except the documents recovered in steps 6 and 8.
10. Delete `~/erp-restore`.

### After loading

The copy is a picture of the past, but SUNAT, TicketYa and the customers did not go back. What each
part needs before the ERP opens again:

| What must hold                                                       | How                                                                                                                                                           | State         |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| No document number is used twice                                     | [Raise the series](#raise-the-series), before anything else. It never gives a number back: a gap is legal                                                     | Done (D2)     |
| What SUNAT received after the copy is known as ours                  | [Say what may have been sent](#say-what-may-have-been-sent), before the ERP opens                                                                             | Done (D3, D6) |
| Documents of register sales issued after the copy are back           | [Get the documents again](#get-the-documents-again), before the ERP opens. Each sale keeps its number and its date                                            | Done (D1, D6) |
| Documents typed in the ERP after the copy are back, with their stock | [Load the documents typed in the ERP](#load-the-documents-typed-in-the-erp), from the damaged database or from their XML                                      | Done (D6)     |
| Sales, voids and links confirmed after the copy arrive again         | [Get the sales again](#get-the-sales-again): TicketYa forgets the receipts since the copy **started** and sends them again; the ERP ignores the ones it has   | Done (E3)     |
| No sale gets a second document, debt or stock movement               | The same command, **before** the sales arrive                                                                                                                 | Done (E2, D6) |
| Registers get the products as they are in the copy                   | In TicketYa, Catálogo › ERP › Sincronizar ahora, in each business. It copies everything and does not depend on the old cursor. The nightly copy does the same | Done (E1)     |
| Status revisions do not go back                                      | Nothing to do: each one is the time of the change, so what changes after loading is always higher than what TicketYa has                                      | Done (E5)     |

#### Raise the series

First, the largest number of each series that TicketYa knows, from `apps/api`:

```sh
npx wrangler d1 execute DB --remote --env production --json \
  --command "$(cat ../erp-api/scripts/after-restore/numbers.sql)" > ~/erp-restore/sales.json
```

Then, from the repository, see what would change, and run it again with `--apply`:

```sh
export ERP_RESTORE_DATABASE_URL='<the new one, owner role>'
export ERP_DAMAGED_DATABASE_URL='<the damaged one, owner role>'   # only if it can still be read
pnpm --filter @ticketya/erp-api after-restore numbers --sales ~/erp-restore/sales.json
```

It moves each series past the largest number that TicketYa or the damaged database have, and skips 1,000 more in **every** series,
guides too, for the documents typed in the ERP that nobody else saw. If more than that could have been issued since the copy, use
`--skip`. Add with `--seen <tenant>/F001-250` what a printed document or SUNAT's portal shows. The numbers skipped count as given: the
series cannot go back, and its company cannot change its RUC. Each run with `--apply` skips again, which does no harm.

**Series created after the copy** are not in it. The command names the ones it knows, and ends with an error so that nobody misses them. When the ERP
opens, and before anyone issues with them:

1. If its branch is missing too, create it **without its TicketYa store**. The ERP gives it its series by itself, from 1.
2. With "Cambiar número", put each series of that branch at the number that the command gave, and the ones it did not name at 1001 or more.
   Create the ones that are still missing with that number.
3. If its whole business was missing, run `after-restore documents --apply` once more right after creating it,
   **with the same file**: it skipped them. Never ask TicketYa again once the ERP is open, because the sales that came back already changed its answer.
4. Only then link the store: from that moment its sales get their documents by themselves.

#### Get the documents again

TicketYa keeps the last status of the document of each register sale. With the UTC time at which the copy started, as the restore printed it, from `apps/api`:

```sh
npx wrangler d1 execute DB --remote --env production --json \
  --command "$(sed 's/COPY_STARTED/2026-12-29 04:30:00/' ../erp-api/scripts/after-restore/documents.sql)" > ~/erp-restore/documents.json
```

After raising the series, with the same `ERP_RESTORE_DATABASE_URL`, and again with `--apply`:

```sh
pnpm --filter @ticketya/erp-api after-restore documents --sales ~/erp-restore/documents.json
```

The list says what happens with each one, and ends with an error if any has to be looked at before the ERP opens:

- `NOT LOADED`: its business is not in the copy. Follow "Series created after the copy".
- `CHECK: in the copy its sale has another document`: the one in the copy was voided or closed, and replaced. Look at both in SUNAT's portal
  and, as soon as the ERP opens, void the old one if the ERP has it as accepted (it has 7 days), or close it by hand if not. Until then the void of
  the sale waits. The sale then waits in "Ventas de caja", and whoever issues it gives it the number that it had.
- `CHECK: its sale is already void here`: the document is valid at SUNAT, or was credited, and the ERP will not have it. Look at it in SUNAT's portal.
- `CHECK: the copy has it as valid, and SUNAT does not`: it was voided after the copy. As soon as the ERP opens, void it there too. Until then the
  void of its sale waits.

It saves them in `recovered_document` and issues nothing yet. Each sale takes its own from there when it comes again, or in the next scheduled run if the
copy has it without one:

- **The document has the same number, date and total**, and is sent as one that SUNAT may have. The XML is a new one: the original is in
  SUNAT's portal.
- **A void waits for the document of its sale**, and its credit note has the same number too. While the document cannot be issued, for example without
  its series, TicketYa keeps the void and sends it again.
- One that was in `conflict` comes back in `conflict`: somebody still has to look at it in SUNAT's portal.
- One that was rejected, closed or voided is not issued again. Its sale waits for a person in "Ventas de caja", unless its void comes.
- One that a person had issued with another customer comes back with the customer of the sale, or waits in "Ventas de caja" if it was a
  factura and the sale had no RUC. TicketYa does not know who it was for: look at the printed one.
- A sale with a product that the copy does not have waits for a person, who knows if it had IGV.
- A document has no IGV if its product had none, and TicketYa does not know that. **If someone changed the IGV of a product after the copy, change it
  again before getting the sales**: open the ERP first, correct the products, and then go on.
- A sale with a line that was linked to a product waits until TicketYa sends the link again.
- **A credit note made by hand** has to be issued again from its document, for the same total: it takes the number that it had. Until
  then, the void of its sale waits.

What TicketYa had not been told when the database failed is not in the file. If the damaged database can still be read, the next command takes it from
there.

#### Load the documents typed in the ERP

The facturas, boletas and credit notes that somebody issued in the ERP after the copy. After getting the documents of the registers, with the same two
variables, and again with `--apply`:

```sh
pnpm --filter @ticketya/erp-api after-restore typed
```

It reads the damaged database (`ERP_DAMAGED_DATABASE_URL`). If that is not possible, download the XML of each document that the copy lacks from SUNAT's
portal, unzip them in one folder and add `--files <folder>`. **Only put there documents that SUNAT accepted and that are not void, and none of a
register sale**: a file does not say it, and that sale would get a second document. Look in TicketYa for a sale of the same time and total.
**Never take the file of a boleta from a customer**: the command only sees that a file agrees with itself, and SUNAT confirms facturas but not boletas.

Each one is issued again with its number, date, lines and customer, so its goods leave and its debt is back, and it keeps the file that was signed. When the
ERP opens it asks SUNAT for the facturas and sends the same file of the rest, as in the next section. The ones that are here are left out, so it can be run
again. Without `--apply` it tries each one alone and undoes it, so of several credit notes of the same line it can say that one would not load. It ends with an error if any is not `loaded`:

- `NOT LOADED: create` or `correct the product`: with the product as it is here, the document would have another IGV. A product that had IGV and is
  missing does not stop it: the line becomes free text and moves no stock.
- `NOT LOADED: Register the exchange rate`: type the one it says for that day, run it again, and then correct the rate if the day had another one.
- `NOT LOADED: … is not accepted here yet`, in a credit note, or `SUNAT todavía no aceptó la guía …`, in a document that invoices one: open the ERP, wait for SUNAT and run it again. From a file,
  the goods of a credit note come back if its reason allows it. Add `--kept 20123456789-07-FC01-3` for each one whose goods did not.
- `NOT LOADED: The series … is missing`: follow "Series created after the copy", and run it again.
- `NOT LOADED: SUNAT never got it`, or did not take it: only the damaged database knew of it. Issue it again by hand, for example what was waiting while the
  sending was paused. It gets a new number, so give the new one to the customer.
- `CHECK`: it needs a person, and the list says why. Those of a register sale that TicketYa had not been told of are saved, as in the previous section.

What does not come back with them:

- How it was paid: one paid at once has the method "Otro". From a file, a boleta always counts as paid. If it was on credit, its debt has to be written
  down apart.
- Payments received after the copy. Record them again.
- Who issued it, SUNAT's receipt (CDR) of the boletas, and the links that customers had. Make a new link if somebody asks.

**Guides and voids have no command.** SUNAT's portal keeps the guides typed after the copy: never issue them again. If the goods of one left with it, correct
the stock with an adjustment, **except when the list says that they leave with their document**. A document that was voided after the copy and
is still valid here has to be voided again with "Anular", within its 7 days.

#### Say what may have been sent

The facturas, boletas, credit notes, voids and guides that were waiting in the copy may have reached SUNAT after it. Without this, the ERP sends them
again, SUNAT answers that it already has them, and the ERP takes them for somebody else's (`conflict`). With the same
`ERP_RESTORE_DATABASE_URL`:

```sh
pnpm --filter @ticketya/erp-api after-restore sent          # and again with --apply
```

It saves a send without an answer for each one. When the ERP opens it asks SUNAT for the facturas and sends the rest again: SUNAT takes
them or says that it has them, and both end as accepted. What had failed for its data (`needs_fix`) is left for a person, as before.
A boleta or a guide that SUNAT already had stays without its CDR, because SUNAT does not give it again.

#### Get the sales again

With the UTC time at which the copy started, from `apps/api`:

```sh
npx wrangler d1 execute DB --remote --env production --command "UPDATE domain_event SET confirmed_at = NULL, next_delivery_at = 1, delivery_attempts = 0 WHERE confirmed_at >= unixepoch('2026-12-29 04:30:00') * 1000"
```

They arrive with the next runs of TicketYa's cron, in batches.

All of this was tested with local databases and stand-ins of SUNAT and TicketYa, never with Neon, Cloudflare or the real SUNAT. **Rehearse a whole restore in
staging before going to production**, and add a row here for whatever a new feature leaves out of the copy.

## Tests

- `packages/erp-db/test/backup.test.ts`: every row, protection and permission comes back; damaged files,
  changed data and databases that are not empty are refused.
- Every night, with the real copy. The run prints how long the restore took.
