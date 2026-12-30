# @ticketya/erp-web

Web app of the ERP: Next.js on Cloudflare with OpenNext. Screens are in Spanish (Peru) and follow
[`docs/BRANDING.md`](../../docs/BRANDING.md). It shares no code or deployment with `apps/web`; the
few UI pieces both use are copies.

## Run it

Start the database and the API first (see [`apps/erp-api`](../erp-api/README.md)), then
`pnpm --filter @ticketya/erp-web dev`, or `pnpm dev` for everything. Open http://localhost:3001.

You sign in with a TicketYa account, so it needs TicketYa running too (`pnpm dev`) and a business
[with the ERP enabled](../../README.md#enable-the-erp-for-a-business). To work without TicketYa, or
with the data of the seed, set the cookie `erp-dev-session` in http://localhost:3001 to a URI-encoded
session, as in the README of the API. In the console of the browser, for the owner of the first
business of the seed:

```js
document.cookie = `erp-dev-session=${encodeURIComponent(
  JSON.stringify({
    tenantId: "demo-ferreteria",
    user: { id: "demo-owner", name: "Ana Demo" },
    roles: ["owner"],
    branches: "all",
  }),
)}; path=/`;
```

Only `next dev` reads that cookie. Delete it to use the real sign-in again.

## Add a screen

1. `src/app/(erp)/<section>/page.tsx`. The folder gives it the menu and the header; the menu is in
   `src/components/shell/nav.ts`.
2. Call the API with the typed client `useWorkspace().api`, through TanStack Query. It belongs to the
   session the screen was opened with: after a sign-in as someone else in another tab, the API refuses
   its requests, and the screens start again with an empty cache.
3. `useWorkspace()` also gives the session, the company and the branch the user works in, which only the
   user changes. It is null without branches, until they choose another when theirs is closed, and
   while an owner or accountant sees all of them (`allBranches`). For everything kept per branch:
   - Lists send `branchFilter` and put `branchFilter?.branchId ?? "all"` in the query key, so that changing the branch reloads the
     screen. In `allBranches`, add `branchColumn()` (`src/lib/branches.ts`).
   - What creates or changes something sends `branch.id`, and is disabled while `readOnly` has a reason,
     which it shows. The API checks it again.
4. `src/components/common.tsx` has the page header and the empty and error states.

### Lists

`DataList` (`src/components/list/data-list.tsx`) has the search, filters, pages, Excel export and all
the states. Give it the columns and a function that calls the endpoint; `audit-log-list.tsx` is a
complete example. The endpoint takes `pageQuerySchema` plus `q`, the names of your `selects`, and
`from` and `to` as Lima days, and answers `total`.

- The search never goes in an address, because names and documents are personal data: `DataList` keeps
  it in memory, and a list with `search` calls its endpoint with a `POST`. The
  exception are the lists of products, whose codes and descriptions are neither: `GET /products` and
  `GET /stock` take `q`.
- Put whatever else decides the rows in `queryKey`, such as the branch.
- Sort by something that never ties, ending with the id: otherwise a row can be missing between pages.
- In `excel`, send amounts and quantities as `{ type: "decimal", value }`, with the exact text of the
  API, and dates as `{ type: "date", value: toLimaExcelSerial(date) }`.

### Forms

`FormDialog`, `TextField` and `Field` (`src/components/form/fields.tsx`) are the pieces; `FormDialog` already
brings what follows. In a form of its own:

- `onKeyDown={moveWithKeys}`: Enter goes to the next field and from the last one to the button that saves,
  and Ctrl+Enter saves from anywhere.
- `useLeaveGuard(changed)`: asks before a link, the back button, a reload or `ask(close)` loses what was
  typed. Render its `dialog` too.
- `AmountInput` for money, unit prices (`kind="price"`, 7 decimals) and quantities (`kind="quantity"`, 4).
  Its value is exact text, never a number. What it cannot read, or has more decimals, stays as it was
  typed: check it with `parseAmount` before sending, which gives null.
- `useSaveKey` for the `Idempotency-Key` of what a retry would duplicate.

### SUNAT account

`/settings/sunat` saves the certificate and the SOL login. Secrets only travel to the API: nothing gives them
back, and the request that carries them is forgotten when its dialog closes. Tests make their own certificate
with `apps/erp-api/test/einvoicing/certificates.ts`; never use a real one.

### Documents SUNAT has not accepted

`/sales/attention` lists them, most urgent first, and `AttentionBanner` says on every screen that there are some. Both
use `GET /sunat-attention`; the reasons are in `ATTENTION_REASONS`. After an action that sends something, call
`useRefreshSending` once `waitForAnswer` ends: the queue answers a moment later. The notice is read again when the
user moves to another screen, never on a timer, so that a screen left open does not keep the database awake. The common
rejections are explained in `src/lib/sunat-errors.ts`, by code; `/sales/attention/days` compares each day what was issued
with what was accepted. The owner closes from there what the sending cannot settle: `src/lib/close-document.ts` offers only
what fits each state, as `closeDocument` in the API does, and the API has the last word. When the sale stands, `IssueAgain`
fills the form of a new document with what the closed one had (`src/lib/issue-again.ts`). It is never sent by itself.

Guides go to another service of SUNAT, with their own login: `guides` of the same answer has theirs, and `SendingPause` shows each
pause with its own button. What they say is in `src/lib/guide-sending.ts`, because a guide has fewer ways out than a document.
The owner voids or closes one from its page or from that list (`CloseGuide`, with the rules in `src/lib/close-guide.ts`), and its
goods come back to the stock. The void itself is done in SUNAT's portal.

### Register sales against TicketYa

`/sales/registers/differences` compares each sale of the registers with the one of the ERP, by day
(`GET /register-sales/differences`). What each difference means and what to do is in
`src/lib/register-sale-differences.ts`. The list of register sales shows a notice when there is any in the last 7 days.
A sale on its way is not a difference: its day says so instead of "Coincide".

### Issuing documents

`/sales/new` keeps what is being written and what was sent in `useIssuing` (`src/components/sales/use-issuing.ts`), outside
of the screen. Its totals come from `@ticketya/erp-api/document-amounts`, the code that the API issues with.

A document is saved in the browser with its `Idempotency-Key` before it is sent. If the answer is lost, nothing else can be
issued until the same request, sent again, says what happened: a new key would issue a second document. An error only
means "it was not issued" with the header `Idempotency-Not-Saved`, or on the first try.

`SearchInput` (`src/components/form/search-input.tsx`) looks for a customer or a product while typing.

### Printing

`PrintDocument` (`src/components/sales/print-document.tsx`) prints a sales document in A4 or 80 mm. The PDF is the one that
the browser saves from the same dialog, named like the files of SUNAT. While it prints, `.print-job` in `globals.css` leaves
it alone on the paper. The QR follows 6.4 of [annex VI](https://www.sunat.gob.pe/legislacion/superin/2019/anexoVI-114-2019.pdf)
of SUNAT's resolution 114-2019 and carries the digest of the signature, so nothing is printed before the file is signed.

### Districts

`@ticketya/shared/ubigeo` has the districts of Peru by INEI code, the one SUNAT asks for: `findDistrict`,
`formatDistrict` and `searchDistricts`. Import it only in the screens that need it: it is 27 KB.
`DistrictInput` (`src/components/form/district-input.tsx`) is the field, controlled or with a `name`.

### Customers and suppliers from another screen

`PartyDialog` (`src/components/parties/party-dialog.tsx`) registers one over the screen that needs it, such
as a purchase: mount it to open it, and `onDone` gets the one that was saved or chosen.

### Despatch guides

`/despatch-guides/transport` keeps the drivers, vehicles and carriers to choose in the guides. `DriverDialog`,
`VehicleDialog` and `CarrierDialog` (`src/components/despatch-guides/transport-dialogs.tsx`) also work over another
screen: `onSaved` gets the one that was saved.

`/despatch-guides/new` issues one. Its rules are in `src/lib/guide-form.ts`, without React. `CarriageFields` and
`checkCarriage` are how the goods travel, the same for any guide. A sale of the register
already took its goods out of the stock; for another reason it is asked, never guessed.

`/sales/:id/guide` is the same form for a factura or a boleta, with what `to-send` of the API says is left, and
`/inventory/transfers/:id/guide` only asks how the goods travel. `useIssuing` and `IssueGuide` are the end of all of them:
one key per form, the summary, and what to do after a lost answer. A line of a sale keeps what is left to send (`sold`), which
is read again when the API refuses the guide.

## Tests

```sh
pnpm --filter @ticketya/erp-web test        # logic, in Node
pnpm --filter @ticketya/erp-web test:e2e    # screens on desktop and tablet, with the real APIs
```

The e2e suite needs the local Postgres and ports 3000, 3001, 8788 and 8797 free. It creates its own database and
drops it at the end. Rows cannot be deleted, so each test uses its own business (`tenant`).
