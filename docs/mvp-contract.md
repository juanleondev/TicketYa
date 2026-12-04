# TicketYa MVP contract

Single source of truth for the API and web agents building the MVP in
parallel. Schemas live in `packages/shared` (`@ticketya/shared`); every name
below is exported from `packages/shared/src/index.ts` together with its
inferred type (`fooSchema` -> `Foo`, request inputs also as `z.input` types
where defaults or transforms apply). Do not change a schema's shape without
updating this document.

## Conventions

- **Base path**: every route is under `/api` (`app.basePath("/api")`). The web
  app reaches it on the same origin through `apps/web/src/app/api/[...path]/route.ts`.
- **Hono RPC**: routes stay chained (`new Hono<AppEnv>().get(...).post(...)`)
  and are mounted with `.route()` in `apps/api/src/app.ts` so `AppType`
  carries them. Validate with `zValidator("json" | "query" | "param" | "form", schema)`.
- **Errors**: every non-2xx JSON body is `errorResponseSchema` (`{ error: string }`).
  Messages a user may see (400 business rules, 404, 409, 422, sale note
  rejection reasons) are written in Spanish (es-PE). 401/403 are mapped by
  status on the client. Validation failures are normalized to `{ error }` by
  the API's `validate()` wrapper (`apps/api/src/lib/validator.ts`) as
  `Dato inválido en "<field path>".`; unknown routes answer 404 `{ error }`.
- **Status codes**: 200 reads/updates, 201 creates, 202 enqueued work, 400
  invalid input, 401 no session / bad token, 403 not admin or no active
  organization, 404 not found **in this tenant**, 409 conflict, 422 nothing to
  do (e.g. export without notes).
- **Money**: integer céntimos (PEN) everywhere (`centsSchema`). Soles only in the UI.
- **Time**: response timestamps are ISO 8601 UTC strings (`toISOString()`,
  `isoDateTimeSchema`). Date filters are Lima business days `YYYY-MM-DD`
  (`limaDateSchema`), converted with `limaDayRange(from, to)` (end exclusive).
  Display with `formatLimaDateTime` / `toLimaDateString`; Excel cells with
  `toLimaExcelSerial`.
- **Tenancy**: every query filters by `c.get("tenantId")`. IDs from another
  tenant behave as 404.
- **Pagination** (admin lists): `pageQuerySchema` (`page` from 1, `pageSize`
  1-100, default 50) and responses extending `pageInfoSchema`
  (`{ page, pageSize, total }`).
- **PINs**: `hashPin` / `verifyPin` / `pinSchema` from `@ticketya/shared`
  (PBKDF2-SHA256, 20000 iterations, `pbkdf2$20000$<salt>$<hash>`).

## Authentication

| Auth              | How                                                                                                                                                    | Sets                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `admin session`   | `requireAdmin`: Better Auth session cookie, active organization, member role `owner` or `admin`                                                        | `userId`, `tenantId`                                   |
| `device`          | `requireDevice`: `Authorization: Bearer <deviceToken>`; SHA-256 hex looked up in `register.device_token_hash` (unique index)                           | `tenantId`, `registerId`, `storeId`                    |
| `device or admin` | Bearer device token if present, otherwise admin session                                                                                                | `tenantId`                                             |
| `agent`           | `requireAgent` (existing): connector agent token                                                                                                       | `tenantId`, `connectorId`                              |
| `phone`           | `requireCompanion`: `Authorization: Bearer <companionToken>`; SHA-256 hex in `companion_link.token_hash`, link not revoked or expired, register active | `tenantId`, `registerId`, `storeId`, `companionLinkId` |
| `public`          | none                                                                                                                                                   |                                                        |

Device tokens: 32 random bytes, base64url, returned once by
`POST /api/v1/admin/registers/:id/activate`; re-activation replaces the hash
(the old device gets 401). Inactive registers (`active = false`) get 401.

## Endpoints

All admin paths are under `/api/v1/admin`, all POS paths under `/api/v1/pos`.
"—" means no body / no schema.

### Platform

| Method   | Path                                     | Auth            | Request             | Response                     | Notes                                                                                                                                   |
| -------- | ---------------------------------------- | --------------- | ------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| GET/POST | `/api/auth/*`                            | public          | Better Auth         | Better Auth                  | Email + password, organization plugin. `organization.create` sets the active organization.                                              |
| GET      | `/api/health`                            | public          | —                   | `{ status: "ok" }`           | Existing.                                                                                                                               |
| POST     | `/api/v1/connectors/:connectorId/ingest` | agent           | `ingestBatchSchema` | `ingestResponseSchema` (202) | Existing. Enqueues to `INGEST_QUEUE`.                                                                                                   |
| GET      | `/api/v1/files/logo`                     | device or admin | —                   | image bytes                  | Streams R2 `tenants/<tenantId>/logo` with its content type; 404 without logo. `Cache-Control: no-cache` (clients key on `logoVersion`). |

### Admin: onboarding and settings

| Method | Path                          | Auth          | Request                                   | Response                         | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------ | ----------------------------- | ------------- | ----------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/v1/admin/me`            | admin session | —                                         | `adminMeResponseSchema`          | Current user, organization and `onboarded` (tenant settings exist). Used by the admin layout to route to `/onboarding`.                                                                                                                                                                                                                                                                                                                                                               |
| POST   | `/api/v1/admin/onboarding`    | admin session | `onboardingRequestSchema`                 | `onboardingResponseSchema` (201) | Creates `tenant_settings`, store "Tienda principal", register "Caja 1" series `NV01`, payment methods Efectivo (cash), Yape (wallet, requiresReference), Plin (wallet, requiresReference), Tarjeta (card), Transferencia (transfer, requiresReference) with `sortOrder` 0..4, and a `rest_api` connector "Catálogo de prueba" with config `{"provider":"mock","revision":0}`, then starts its first sync (best effort) so the POS has a catalog right away. 409 if already onboarded. |
| GET    | `/api/v1/admin/settings`      | admin session | —                                         | `settingsResponseSchema`         | 404 before onboarding.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| PATCH  | `/api/v1/admin/settings`      | admin session | `updateSettingsRequestSchema`             | `settingsResponseSchema`         | Partial; `null`/`""` clears nullable fields.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| POST   | `/api/v1/admin/settings/logo` | admin session | `logoUploadFormSchema` (multipart `file`) | `settingsResponseSchema`         | PNG/JPEG/WebP, at most `LOGO_MAX_BYTES` (256 KB). Stored at R2 `tenants/<tenantId>/logo`; sets `logoKey` and bumps `updatedAt` (`logoVersion`).                                                                                                                                                                                                                                                                                                                                       |
| DELETE | `/api/v1/admin/settings/logo` | admin session | —                                         | `settingsResponseSchema`         | Deletes the R2 object and clears `logoKey`.                                                                                                                                                                                                                                                                                                                                                                                                                                           |

`logoVersion` = `String(tenant_settings.updatedAt.getTime())` when a logo
exists, else null.

### Admin: stores, registers, team, payment methods

| Method | Path                                   | Auth          | Request                            | Response                            | Notes                                                                                                                                                               |
| ------ | -------------------------------------- | ------------- | ---------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/v1/admin/stores`                 | admin session | —                                  | `storesResponseSchema`              | Non-deleted stores by name.                                                                                                                                         |
| GET    | `/api/v1/admin/registers`              | admin session | —                                  | `registersResponseSchema`           | All registers with `storeName` and `hasDevice`.                                                                                                                     |
| POST   | `/api/v1/admin/registers`              | admin session | `createRegisterRequestSchema`      | `registerResponseSchema` (201)      | Series uppercased, `^[A-Z0-9]{2,8}$`, 409 if used in the tenant; 404 unknown store.                                                                                 |
| POST   | `/api/v1/admin/registers/:id/activate` | admin session | —                                  | `activateRegisterResponseSchema`    | Issues a new device token (shown once), stores its SHA-256 hex hash. Replaces any previous token.                                                                   |
| GET    | `/api/v1/admin/sellers`                | admin session | —                                  | `sellersResponseSchema`             | Every member of the organization (owners and admins too) with `hasPin`, `pinOnly`.                                                                                  |
| POST   | `/api/v1/admin/sellers`                | admin session | `createSellerRequestSchema`        | `sellerResponseSchema` (201)        | Inserts `user` (email `seller-<uuid>@` + `SELLER_EMAIL_DOMAIN`, no `account` row, so no password login), `member` with role `member` and `cashier_pin` (`hashPin`). |
| PUT    | `/api/v1/admin/sellers/:userId/pin`    | admin session | `setPinRequestSchema`              | `sellerResponseSchema`              | Upserts `cashier_pin` for any member of the tenant, including the caller. 404 if not a member.                                                                      |
| GET    | `/api/v1/admin/payment-methods`        | admin session | —                                  | `paymentMethodsResponseSchema`      | Includes inactive ones; `sortOrder`, then name.                                                                                                                     |
| POST   | `/api/v1/admin/payment-methods`        | admin session | `createPaymentMethodRequestSchema` | `paymentMethodResponseSchema` (201) | `sortOrder` = max + 1.                                                                                                                                              |
| PATCH  | `/api/v1/admin/payment-methods/:id`    | admin session | `updatePaymentMethodRequestSchema` | `paymentMethodResponseSchema`       | Enable/disable via `active`. Methods are never deleted (sale notes reference them).                                                                                 |

### Admin: catalog

| Method | Path                                | Auth          | Request                            | Response                              | Notes                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------ | ----------------------------------- | ------------- | ---------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/api/v1/admin/connectors`          | admin session | —                                  | `connectorsResponseSchema`            | With `provider` (from `restApiConnectorConfigSchema`) and `lastRun`.                                                                                                                                                                                                                                                                                                                                                     |
| POST   | `/api/v1/admin/connectors`          | admin session | `createConnectorRequestSchema`     | `createConnectorResponseSchema` (201) | `sqlserver_agent`: returns `agentToken` once (32 random bytes base64url, SHA-256 hex stored in `agent_token_hash`). `rest_api`: config `{ provider, revision: 0 }`, `agentToken` null.                                                                                                                                                                                                                                   |
| POST   | `/api/v1/admin/connectors/:id/sync` | admin session | —                                  | `triggerSyncResponseSchema` (202)     | `rest_api` only (400 otherwise, 409 if paused or if a run started in the last 10 minutes is still `running`). Bumps `config.revision`, creates a `sync_run` (mode `full`), fetches the provider catalog and enqueues `IngestMessage`s of at most 100 products, each with its `index` and the run's `totalBatches`, the last with `final: true`. Unknown provider: run marked failed with "Provider not configured", 400. |
| GET    | `/api/v1/admin/connectors/:id/runs` | admin session | `syncRunsQuerySchema` (query)      | `syncRunsResponseSchema`              | Most recent first.                                                                                                                                                                                                                                                                                                                                                                                                       |
| GET    | `/api/v1/admin/products`            | admin session | `productSearchQuerySchema` (query) | `productSearchResponseSchema`         | FTS5 over `product_fts` (prefix query per normalized token, tenant synonyms OR-ed within a token, tokens AND-ed, BM25 order), plus semantic-only matches appended when AI + VECTORIZE are bound. Non-deleted only. Empty `q` lists by name.                                                                                                                                                                              |

Cron (`*/10 * * * *`) runs the same sync for active `rest_api` connectors whose
`lastSyncAt` is null or older than 10 minutes (with one minute of slack, since
`lastSyncAt` is set when the queue finishes, slightly after the tick), skipping
connectors with a run started in the last 10 minutes still `running`.

Ingest processing (queue consumer, `apps/api/src/queues/ingest.ts`):

- Every batch upserts with `upsertProducts`. Products whose data did not change
  only record `lastSeenRunId` and keep their `version`, so registers pull just
  real changes; `embedding_status` goes back to `pending` only when the name,
  brand, category or description change. `sync_run.upserted` counts created or
  changed products, `received` every product received.
- Agent runs get their `sync_run` row on the first batch.
- Every batch carries its `index` (from 0); the final batch must carry
  `totalBatches` (server syncs put it in every batch). Processed batches are
  recorded in `sync_run_batch` (primary key tenant, run, index), so a batch
  delivered twice (queues are at-least-once, agents may resend) is upserted and
  counted once; `received`, `upserted` and `batches` are derived from that table.
- Queues do not keep order, so a run is finalized only when `batches` reaches
  `expected_batches`, never just because the `final` batch arrived.
- Finalizing a `full` run soft-deletes the connector's products not seen in the
  run (each with its own new version), removes their vectors, marks the run
  `succeeded` with `deleted` and sets `connector.lastSyncAt`. Only the
  connector's latest run deletes: an older run finishing late is marked
  `succeeded` with `deleted: 0`. A product restored by a later snapshot goes
  back to `embedding_status = pending`. A batch error marks the run `failed` (it
  is then never finalized, so a partial snapshot deletes nothing) and retries
  the message.
- The consumer runs with `max_concurrency: 1`: product versions are reserved
  before they are written, so concurrent consumers could commit them out of
  order and a register's `version > cursor` pull would skip rows.

### Admin: sale notes, reconciliation, exports

| Method | Path                                         | Auth          | Request                            | Response                          | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------ | -------------------------------------------- | ------------- | ---------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/v1/admin/sale-notes`                   | admin session | `saleNotesQuerySchema` (query)     | `saleNotesResponseSchema`         | Filters: Lima `from`/`to` on `issuedAt`, `sellerId`, `registerId`, `status`, `exported` (`yes`/`no`). Newest first.                                                                                                                                                                                                                                                                                                                                                                                               |
| GET    | `/api/v1/admin/sale-notes/:id`               | admin session | —                                  | `saleNoteDetailResponseSchema`    | Items by `position`, payments.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| POST   | `/api/v1/admin/sale-notes/:id/void`          | admin session | `voidSaleNoteRequestSchema`        | `saleNoteDetailResponseSchema`    | Sets `status=voided`, `voidedAt`, `voidedBy`, `voidReason`; writes `domain_event` `sale_note.voided` and `audit_log`. 409 if already voided.                                                                                                                                                                                                                                                                                                                                                                      |
| GET    | `/api/v1/admin/unlisted-items`               | admin session | `unlistedItemsQuerySchema` (query) | `unlistedItemsResponseSchema`     | Items with `is_unlisted = 1`. `pending`: `reconciledAt` null; `linked`: product set; `confirmed`: reconciled without product. Oldest first.                                                                                                                                                                                                                                                                                                                                                                       |
| POST   | `/api/v1/admin/unlisted-items/:id/reconcile` | admin session | `reconcileItemRequestSchema`       | `reconcileItemResponseSchema`     | `productId` links (404 if not a tenant product), `null` confirms as-is. Sets `reconciledBy`/`reconciledAt`. Re-reconciling overwrites.                                                                                                                                                                                                                                                                                                                                                                            |
| POST   | `/api/v1/admin/exports`                      | admin session | `createExportRequestSchema`        | `exportBatchResponseSchema` (201) | Synchronous .xlsx (`apps/api/src/lib/xlsx.ts`, fflate) with sheets "Notas", "Ítems", "Pagos" (Spanish headers) at R2 `tenants/<tenantId>/exports/<batchId>.xlsx`; creates `export_batch` (`ready`) and sets `exportedAt`/`exportBatchId` on the notes. With `onlyNotExported` the notes are claimed (`exported_at IS NULL` guard) under a `pending` batch before the file is built, so concurrent exports never share a note; a failed upload releases them and marks the batch `failed`. 422 if no note matches. |
| GET    | `/api/v1/admin/exports`                      | admin session | —                                  | `exportsResponseSchema`           | Newest first, at most 50.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GET    | `/api/v1/admin/exports/:id/download`         | admin session | —                                  | .xlsx bytes                       | `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `Content-Disposition: attachment; filename="<exportFileName(filters)>"`. 404 if missing.                                                                                                                                                                                                                                                                                                                                       |
| GET    | `/api/v1/admin/vouchers/:id/file`            | admin session | —                                  | image bytes                       | Payment voucher photo of the tenant with its stored content type. 404 if unknown. The sale note detail lists `voucherId` and `voucherUploaded` per payment.                                                                                                                                                                                                                                                                                                                                                       |

### POS (device)

| Method | Path                            | Auth   | Request                                      | Response                            | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------ | ------------------------------- | ------ | -------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/v1/pos/bootstrap`         | device | —                                            | `posBootstrapResponseSchema`        | Settings for the ticket, store, register (`lastNumber`), active payment methods, sellers with a PIN (`pinHash`), synonym groups.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GET    | `/api/v1/pos/catalog`           | device | `posCatalogQuerySchema` (query)              | `posCatalogResponseSchema`          | Existing `pullProducts` (cursor = product `version`). Includes inactive and deleted rows so devices can drop them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| POST   | `/api/v1/pos/sale-notes`        | device | `posSaleNotesRequestSchema`                  | `posSaleNotesResponseSchema`        | At most 50 notes; existing idempotent `pushSaleNotes`. Rejected (with a Spanish `reason`, shown in history): `registerId`/`storeId` differ from the device's, unknown series, `sellerId` not a member of the tenant, a non-null `productId` not in the tenant catalog, unknown payment method, series + number already used (unless the stored note has the same id, e.g. two tabs pushing at once: accepted). Payments must add up to the total (`saleNoteInputSchema`; a 400 makes the POS retry note by note). The POS only pushes notes of the register its token belongs to; notes issued for another register wait in the outbox until that register is activated again. See `REJECTION` in `apps/api/src/services/sale-notes.ts`. |
| GET    | `/api/v1/pos/search`            | device | `posSearchQuerySchema` (query)               | `posSearchResponseSchema`           | Semantic only: `{ available, productIds }` (topK 20, active and non-deleted). `available: false` without AI/VECTORIZE bindings.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| PUT    | `/api/v1/pos/vouchers/:id`      | device | `voucherUploadFormSchema` (multipart `file`) | `voucherResponseSchema`             | Voucher photo taken on the register; `:id` is a client UUIDv7 used as `payments[].voucherId`. Idempotent: an id already stored for this register returns it; for another register or tenant, 409. JPEG/PNG/WebP detected from the bytes, at most `VOUCHER_MAX_BYTES` (2 MB). Stored at R2 `tenants/<tenantId>/vouchers/<id>`. Can arrive before or after the note that uses it.                                                                                                                                                                                                                                                                                                                                                          |
| GET    | `/api/v1/pos/vouchers`          | device | `posVoucherInboxQuerySchema` (query)         | `posVoucherInboxResponseSchema`     | Photos the linked phone sent to this register after `since` (server clock, from `serverTime`), newest first, at most 10.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| GET    | `/api/v1/pos/vouchers/:id/file` | device | —                                            | image bytes                         | Only this register's vouchers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| GET    | `/api/v1/pos/companion`         | device | —                                            | `companionStatusSchema`             | `none`, `pairing` (an unclaimed code) or `linked`, plus `serverTime`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| POST   | `/api/v1/pos/companion/pair`    | device | —                                            | `companionPairResponseSchema` (201) | Revokes the current phone and code, returns a new one-time code (6 chars of `PAIR_CODE_ALPHABET`, SHA-256 stored, 2 minutes). The register shows it as a QR of `/c#<code>`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| DELETE | `/api/v1/pos/companion`         | device | —                                            | `companionStatusSchema`             | Unlinks the phone and drops any unclaimed code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

`payments[].voucherId` (optional UUID) links a payment to its voucher photo; it is stored
as is, without a foreign key, because the photo may be uploaded after the note.

### Linked phone

A phone linked to a register takes voucher photos (Yape, Plin, transfer screens) for it.
The register asks for photos by polling `GET /pos/vouchers` every 2 seconds only while its
"Usar celular" dialog is open, so no realtime channel is needed.

| Method | Path                             | Auth   | Request                                      | Response                             | Notes                                                                                                                                                                                          |
| ------ | -------------------------------- | ------ | -------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/v1/companion/claim`        | public | `companionClaimRequestSchema`                | `companionClaimResponseSchema` (201) | Code is case-insensitive and ignores separators. Works once, within 2 minutes; otherwise 404. Returns the phone token (shown once, valid 12 hours) and the business, store and register names. |
| GET    | `/api/v1/companion/me`           | phone  | —                                            | `companionInfoSchema`                | 401 once the register unlinks the phone, pairs another one or is deactivated.                                                                                                                  |
| DELETE | `/api/v1/companion/me`           | phone  | —                                            | 204                                  | The phone unlinks itself.                                                                                                                                                                      |
| PUT    | `/api/v1/companion/vouchers/:id` | phone  | `voucherUploadFormSchema` (multipart `file`) | `voucherResponseSchema`              | Same rules as `PUT /pos/vouchers/:id`, stored with `source = phone` for the linked register.                                                                                                   |

The old session-based `/api/v1/sync/*` routes are removed.

## Semantic search

Optional bindings `AI` (Workers AI) and `VECTORIZE` (1024 dims, cosine) are
declared only in the staging/production wrangler envs and typed as optional
in `Bindings`. Model `@cf/baai/bge-m3`; embed at most 50 texts per call;
vectors are upserted with `namespace = tenantId`, `id = product.id`. Products
stay `embedding_status = pending` when the bindings are missing. Embedding runs after
every ingest message (at most max(100, batch size) pending products) and is best
effort: a Workers AI error leaves products `pending` without failing the run.
Semantic search errors are logged and return `{ available: true, productIds: [] }`.

## Web client groundwork (`apps/web/src/lib`)

- `auth-client.ts`: `authClient` (Better Auth React + `organizationClient`), plus
  `signIn`, `signUp`, `signOut`, `useSession`.
- `api.ts`: `adminApi` (session cookie), `createPosApi(token)`, `posApi()`
  (reads the device token from Dexie per request), `deviceAuthHeaders()`,
  `parseResponse` / `DetailedError` (from `hono/client`), `apiErrorStatus`,
  `apiErrorMessage` (Spanish). Typical use:
  `const data = await parseResponse(adminApi.api.v1.admin.settings.$get())`.
  `api` is a deprecated alias kept only for the legacy `lib/sync.ts`.
- `device.ts`: `saveDeviceRegistration({ token, registerId, storeId, series, lastNumber })`,
  `getDeviceRegistration()`, `clearDeviceRegistration()`, `useDeviceRegistration()`.
  Switching to another register clears cached catalog/bootstrap data (keeps notes and outbox).
- `local-db.ts` (Dexie version 3): tables `products`, `saleNotes`, `outbox`,
  `meta`, `sellers`, `paymentMethods`, `vouchers` (photos taken on the register,
  attached to a note when it is issued and deleted once uploaded by the sync engine); typed `meta` keys via `MetaValues`
  (`device`, `catalogCursor`, `lastNumber`, `bootstrap`, `logo`, `lastSyncAt`)
  with `getMeta` / `setMeta`. The POS agent may add tables/indexes in a new
  Dexie version but must keep the `device` meta entry shape used by `device.ts`.
- Numbering: next number = max(`meta.lastNumber`, highest local note of the
  series, bootstrap `register.lastNumber`) + 1, assigned inside a Dexie transaction.
- UI kit (`components/ui`, base-nova / Base UI): alert, badge, button, card,
  dialog, input, label, native-select, separator, skeleton, sonner (`<Toaster />`
  already in `app/layout.tsx`; use `toast` from `sonner`), table, tabs, textarea.
- Packages available: `minisearch`, `dexie`, `dexie-react-hooks`, `better-auth`,
  `@tanstack/react-query`, `sonner`. Do not edit `package.json` or the lockfile.

## Ownership map

Later agents must respect it; anything outside your area is read-only.

| Agent                                 | Owns                                                                                                                                                                                                                                                                                                |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API agent                             | `apps/api/**`, `packages/db/**` (new migrations only).                                                                                                                                                                                                                                              |
| POS agent                             | `apps/web/src/app/pos/**`, `apps/web/src/components/pos/**`, `apps/web/src/lib/pos/**`, `apps/web/src/lib/search.ts`, `apps/web/src/lib/local-db.ts`, `apps/web/src/app/manifest.ts`, `apps/web/public/**`. Also the legacy `apps/web/src/lib/sync.ts` (replace it under `lib/pos/` and delete it). |
| Admin agent                           | `apps/web/src/app/admin/**`, `apps/web/src/app/login/**`, `apps/web/src/app/onboarding/**`, `apps/web/src/components/admin/**`, `apps/web/src/app/page.tsx`.                                                                                                                                        |
| Shared, read-only for both web agents | `apps/web/src/lib/api.ts`, `apps/web/src/lib/auth-client.ts`, `apps/web/src/lib/device.ts`, `apps/web/src/lib/utils.ts`, `apps/web/src/components/ui/**`, `apps/web/src/app/layout.tsx`.                                                                                                            |

`packages/shared` and this document are frozen for the parallel phase; if a
contract change is unavoidable, note it in your report instead of editing them.
