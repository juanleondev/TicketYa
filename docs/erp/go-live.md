# Put the ERP in production

The order to follow, once, for the first business. Each step says how to check it: do not start the
next one until it passes. The details are in the linked guides.

> **None of this was ever run.** Nothing was tried on real Cloudflare or Neon, nor against the real SUNAT.
> Do steps 1 to 3 and 5 to 8 in **staging** first, with invented data (names end in `-staging`, `--env staging`, and a merge
> or a manual run deploys instead of a release). Staging sends facturas, boletas, credit notes and voids to SUNAT's test service. Guides have no test service.

## Before you start

These stop the launch. Do not work around them:

- [ ] Somebody rehearsed a whole [restore](backups.md#restore) in staging, with every row of "After loading". Its commands exist and have
      tests, but nobody ran them on Neon or Cloudflare. Without them a restored copy repeats document numbers.
- [ ] The owner and the accountant answered the [open questions](einvoicing.md#6-open-questions). Two stop everything: the company
      must **not** be obliged to use an OSE, and the prices of the registers **must include IGV**. The code takes the IGV out of them.
- [ ] If the products come today from the SQL Server agent, try the way back in staging: "Volver a usar" on the agent, in
      Catálogo. The agent has to stay installed and running in the store, also while the ERP is the source.
- [ ] There is a way to load the products. The ERP has forms, but no importer of a product list.
- [ ] The Cloudflare plan is decided. Workers Free allows 100,000 rows written to D1 a day, about 11 for each
      product copied to TicketYa and 2 for each one it replaces (counted in the code, not measured). Some 7,500 products that replace as many
      fill a day, and then no register syncs until 7 p.m. It also keeps queue messages only 24 hours. Nobody measured whether signing a document fits in its CPU limit.
- [ ] The owner has: the company's certificate (`.pfx` or `.p12`) and its password, registered in the SOL menu; a
      **secondary** SOL user that can send documents; and for guides, the `client_id` and `client_secret` from the SOL menu.
- [ ] The list of series that the current system uses, to choose others.

## Secrets

Never in the repository, ClickUp or a chat. Keep a copy of the ones marked \* in a password manager.

| Where                                      | Name                          | Value                                                                                                                                  |
| ------------------------------------------ | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub environment `production`            | `CLOUDFLARE_ACCOUNT_ID`       | The one TicketYa already uses                                                                                                          |
|                                            | `CLOUDFLARE_API_TOKEN`        | The same token, with permission to edit Hyperdrive too                                                                                 |
|                                            | `ERP_DATABASE_URL_PRODUCTION` | Neon: direct connection string (no `-pooler`) of the **owner** role                                                                    |
| Hyperdrive `ticketya-erp`                  | Connection string             | Neon: direct connection string of the role **`erp_app`**                                                                               |
| Workers `ticketya-api`, `ticketya-erp-api` | `ERP_SERVICE_SECRET`          | `openssl rand -base64 32`, **the same in both**                                                                                        |
| Worker `ticketya-erp-api`                  | `ERP_SECRETS_KEY` \*          | `openssl rand -base64 32`. If it is lost, every business saves its certificate and logins again, and the links given to customers stop |
|                                            | `ERP_LOOKUP_TOKEN`            | Optional: the token of the [RUC and DNI service](lookups.md)                                                                           |
|                                            | `ERP_SUNAT_PRODUCTION`        | `on`, only in step 9                                                                                                                   |
|                                            | `ERP_SUNAT_GUIDES_PRODUCTION` | `on`, only in step 10                                                                                                                  |
| GitHub environment `erp-backup`            | Eight values                  | [backups.md](backups.md#set-it-up), step 5                                                                                             |

The two web Workers need none. The certificate and the SOL logins are not Worker secrets: the owner types them in the ERP.

## The platform

1. **Neon.** Project, database `erp` and role `erp_app`, **before** the first migration
   ([packages/erp-db](../../packages/erp-db/README.md#neon-what-the-owner-has-to-create)). Save `ERP_DATABASE_URL_PRODUCTION` in GitHub.
   - _Check:_ `select rolname from pg_roles where rolname = 'erp_app'` gives one row.
2. **Hyperdrive and permissions.** Create `ticketya-erp` with `--caching-disabled`
   ([apps/erp-api](../../apps/erp-api/README.md#staging-and-production)) and merge its id in place of
   `__ERP_PRODUCTION_HYPERDRIVE_ID__`. In GitHub, let the environment `production` accept the tags `erp-v*`.
   - _Check:_ `npx wrangler hyperdrive get <id>` shows the user `erp_app` and caching disabled.
3. **Deploy, in this order.** Each API binds to the other, so the first time takes three releases:
   1. **TicketYa**, a `v*` release of the current `main`. The ERP needs its `ErpService`.
   2. **ERP**, an `erp-v*` release: `gh release create erp-v0.1.0 --latest=false --generate-notes`. It applies the
      migrations, creates the queues, and deploys the API and then the web. Then set `ERP_SERVICE_SECRET` in both APIs and
      `ERP_SECRETS_KEY` in the ERP, with `npx wrangler secret put <name> --env production` in `apps/api` and `apps/erp-api`.
      Not before: there is no `ticketya-erp-api` yet, wrangler would create an empty one, and TicketYa would bind to it.
   3. **TicketYa again**, another `v*` release. Only now it binds to the ERP.

   From then on, when a change touches both, release first **the one that receives**. That is nearly always `erp-v*` before `v*`: an
   older ERP does not know TicketYa's new messages. It is the other way round when the ERP calls something new of TicketYa's
   `ErpService` (`packages/contracts/src/erp-service.ts`). If a change does both, split it into two releases.
   - _Check, ERP run:_ it says `Applied to production: …`, not "The ERP was not deployed to production". Then
     https://ticketya-erp-web.jjleoncamilo.workers.dev/api/health answers `{"status":"ok"}`.
   - _Check, second TicketYa run:_ "Bind to the ERP" says `Bound to ticketya-erp-api.`

4. **Backups**: all of [Set it up](backups.md#set-it-up), after the first migration.
   - _Check:_ a good run, the alert email, and **one copy restored with the real private key**.

## The business

5. **Enable the ERP** in TicketYa, from `apps/api`, before anyone counts stock:

   ```sh
   npx wrangler d1 execute DB --remote --env production --command "SELECT id, name FROM organization"
   npx wrangler d1 execute DB --remote --env production --command "UPDATE tenant_settings SET erp_enabled_at = unixepoch() * 1000 WHERE tenant_id = '<id>' AND erp_enabled_at IS NULL"
   npx wrangler d1 execute DB --remote --env production --command "SELECT erp_enabled_at FROM tenant_settings WHERE tenant_id = '<id>'"
   ```

   **Write down that number**: going back needs it. It is the start date of the **whole business**: a date per store does
   not exist. Sales received before it never go to the ERP; later ones are sent, but the ERP
   refuses them until its company exists, so do the first part of step 6 right away.
   Registers also start to offer Boleta and Factura: tell the sellers to use "Solo nota de venta" until step 9.
   - _Check:_ the owner sees "Ir al ERP" in the admin panel. Signed in, `/api/health?db=1` on the ERP's address answers `"database":"ok"`.

6. **Set up the company**, in Configuración, as its owner:
   1. **Empresa**: RUC, legal name, address and ubigeo, as SUNAT has them. The RUC cannot change after the first document.
   2. **Sucursales**: one for each store, with SUNAT's establishment code, address and ubigeo (guides need them), linked to its
      TicketYa store.
   3. **Series**: each branch is born with `F001`, `B001`, `FC01`, `BC01` and `T001`, or the next free ones, starting at 1. Where
      the current system uses one of them, delete it and create another **now**: once used it stays. Two systems with the same series
      repeat numbers that SUNAT already has.
   4. **Usuarios**: a role and branches for each person. **Tipo de cambio**: today's must be there, or type it.
   5. **Conexión con SUNAT**: the certificate and the secondary SOL user. Nothing is sent yet.
   - _Check:_ every store is linked, every branch has its five series and none belongs to the current system, and Conexión con SUNAT
     shows the certificate valid and with the company's RUC. In Ventas › Ventas de cajas no sale waits for a branch.
     In TicketYa, press Reenviar in "Envíos al ERP" for the sales with "El ERP no pudo procesarla.": by themselves they may take days.
7. **Products**, with their prices. Then in TicketYa, Catálogo › "Usar el catálogo del ERP". It has to come before
   the count: products of the previous catalog move no stock in the ERP.
   - _Check:_ the number of products is the expected one, and after synchronizing, each register finds some with the right price.
8. **Opening count** of each branch, in Inventario › Conteos, and apply it. Selling goes on meanwhile.
   A store can count on another day, but its stock means nothing until then.
   - _Check:_ a sale note at each store appears in Ventas de cajas and takes its goods from the stock of its branch. In TicketYa,
     "Envíos al ERP" has nothing to review.

## SUNAT, last

**There is no rehearsal in production.** What is issued before the switch is on waits as pending, and is sent for real when it
goes on. Issue nothing as a test.

Before step 9, look for what the sellers asked for by mistake since step 5: "Comprobantes por revisar" (`/sales/attention`) shows what has
waited for an hour, and Ventas › Comprobantes the rest. If there is any, decide with the accountant **before** turning it on: one that the current system
already issued would be declared twice.

9. **Facturas, boletas, credit notes and voids.** From `apps/erp-api`:

   ```sh
   echo on | npx wrangler secret put ERP_SUNAT_PRODUCTION --env production
   ```

   It is for every business of the ERP that has a certificate. What was already waiting goes out by itself in a scheduled run (7:00,
   9:00 or 12:00 in Lima; what is less than an hour old, in the one after), or when someone retries it. Issue **one** real sale from the ERP, preferably a factura, whose
   answer can be looked up in SUNAT, and wait for it before the next. Then let the registers issue, one store at a time, and
   set the usual document of each register.
   - _Check:_ the document is accepted and its CDR downloads; the same document appears in SUNAT's portal; "Comprobantes por revisar"
     is empty. A wrong login **pauses the whole business**: fix it in Conexión con SUNAT and resume. Look at the panel every
     day of the first week: nobody gets an email. The last day is the 3rd after the date for a factura and the 5th for a boleta.
   - While the current system also sends, each one keeps its own series, and it must not number its void notices from 50001.
10. **Guides**, another day. The owner saves the `client_id` and `client_secret` in Conexión con SUNAT, and then:

    ```sh
    echo on | npx wrangler secret put ERP_SUNAT_GUIDES_PRODUCTION --env production
    ```

    SUNAT has never seen one of our guides, so send the first with time to issue it elsewhere. Goods leave only when it is accepted.
    Guides that waited longer than the day after their date end as `expired` when this goes on, and
    their goods stay out: the owner closes each one and says whether they left.
    - _Check:_ the first guide is accepted, and its CDR downloads.

## Go back

Start with the smallest step that solves it. None of them deletes data. **Never** delete the database, a queue or a Worker, and never go
back to the current system with the series of the ERP: what was accepted stays valid, and is only corrected with a void or a credit note.

| Problem                               | What to do                                                                                                                                                                                                                                                                                                                                                                                          | What happens meanwhile                                                                                                                         |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| SUNAT rejects, or we send bad files   | `npx wrangler secret delete ERP_SUNAT_PRODUCTION --env production` (or the one of guides). Turn it on again as in steps 9 and 10                                                                                                                                                                                                                                                                    | Documents keep their number and wait, **but their deadline does not**. Registers can still ask for them: tell the sellers to use the sale note |
| A release of the ERP is bad           | Publish a fix as a new `erp-v*`. If it cannot wait, publish the previous code as a new release: `gh release create erp-v<new> --target <commit of the previous tag> --latest=false`. Migrations already applied stay, and the older code runs on the newer tables: `production is up to date.` and `/api/health` do **not** prove that it works. Check that a new sale note reaches Ventas de cajas | Registers sell. Their sales wait in TicketYa and arrive later                                                                                  |
| The catalog is wrong at the registers | In Catálogo, press "Volver a usar" on the SQL Server agent, or connect Susii again. The products that the agent had come back in moments, with the prices it last sent, and it sends what changed later. To have it send everything at once, stop it, delete its `agent.state.json` and start it                                                                                                    | Sales of those products move no stock in the ERP                                                                                               |
| The business has to leave the ERP     | First the catalog, as above. Then, from `apps/api`, `npx wrangler d1 execute DB --remote --env production --command "UPDATE tenant_settings SET erp_enabled_at = NULL WHERE tenant_id = '<id>'"`, and read it back as in step 5. To return, write back **the number you wrote down**, not the time of now: the sales made in between are then sent. With a new time they are left out for good      | Nobody of the business enters the ERP, and registers offer only the sale note. Documents already issued **still go to SUNAT**, unseen          |
| Data was lost or damaged              | [Restore](backups.md#restore) into a **new** database, never over the current one, and do all of "After loading" before opening                                                                                                                                                                                                                                                                     | Registers sell. What was typed only in the ERP since the copy is typed again                                                                   |
