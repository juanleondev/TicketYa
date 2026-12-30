# E-invoicing: sending to SUNAT and its rules

Research for ClickUp task D1, closed on 2026-12-29. It feeds D2 (facturas and
boletas), D3 (sending), D4 (credit notes and voids), D5 (alerts), D6 (guides) and
E6 (voiding a sale).

> **Pending.** Nothing was sent to the real SUNAT yet, only to its test service.
>
> - [x] One accepted document of each type in the test service: factura, boleta, credit note and void (D3, D4).
> - [ ] Before production, from the owner and as secrets: certificate, secondary SOL user, guide API credentials.
> - [ ] The accountant answers the questions in section 6.

How sure each statement is:

| Mark              | Meaning                                                                      |
| ----------------- | ---------------------------------------------------------------------------- |
| **[official]**    | Read on a SUNAT page or resolution, linked                                   |
| **[provider]**    | The provider says it about itself                                            |
| **[third party]** | A blog or a media article; not found in an official source                   |
| **[unconfirmed]** | Not found, or our own knowledge. Do not build on it without testing it first |

Sources were read through a tool that extracts text from the page or PDF, using copies
retrieved on 27-29 December 2026 unless noted. The accountant should check the articles in
section 2 against the originals before launch.

## Proven against the test service

On 2026-12-30, with invented data and a certificate made on the spot, `e-beta.sunat.gob.pe` accepted from our code:

- **Facturas**: cash, instalments, dollars, exempt and unaffected lines, discounts, free goods, detraction, a guide, amounts
  of cents, and every unit of `SUNAT_UNITS`.
- **Boletas**: with DNI, foreigner's card, passport and RUC, in dollars, and without a customer (type `0`, number `-`).
- **Credit notes** of both, whole, by quantity and by amount, with the reasons 01 to 07, 09 and 10.
- **Voids** of facturas (RA) and boletas (RC), in soles and dollars, numbered from 50001.

What it taught us, with its answers in `apps/erp-api/test/einvoicing/answers`:

- **It rejects with a fault, not with a CDR**, also for 2000-3999, and often with HTTP 200.
- **Its CDR does not bring `DocumentHash`.** A document found by a lookup is ours if we had sent that number.
- **The notice that voids a boleta** needs the IGV rate (2992), also without IGV, and refuses the total of free goods (2256).
- **With about 5 calls at once, its gateway answers some with a bare HTTP 401**, without SOAP. It is not about the login: calls one
  after the other never get it. `callSunat` tries those again for some seconds, and the queue sends two at a time.
- **Amounts may differ by up to 1.00** from what SUNAT works out, in the total and in the IGV of a line (3279, 3103), as
  `request.ts` says. A customer's name of 2 characters is rejected (2022).

## Not proven

The test service accepts any SOL user and password, any date and any RUC of a customer, and forgets every document. So
these are still open, and only the real SUNAT can answer them:

- What it answers to a wrong login. We expect a fault with 0102; a bare 401 pauses the business only if it lasts.
- How it answers a file it already has, for facturas and for boletas.
- Its deadlines, and voids or credit notes of documents it does not have.
- Whether the real one also rejects with faults, and whether its CDR brings the hash.
- What each error code means for us (`sunat/outcomes.ts`), beyond 0127, 0306, 1036, 2335 and a few of 2000-3999.
- The codes of the lookup service. The test service does not have it.

## 1. How documents reach SUNAT

**Decided by the owner on 2026-12-29: we send straight to SUNAT, without a paid provider**, as
the system being replaced does. In SUNAT's terms, the "SEE del contribuyente": our Worker builds
the UBL 2.1 XML, signs it with the company's certificate and calls SUNAT's web services. There is no fee per
document or per month.

| What                                      | Where                                                                                                                                                                  | Source                                      |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Facturas, boletas, credit and debit notes | `sendBill`: one signed XML in a ZIP; answers with the CDR at once                                                                                                      | [official] [Programmer's manual][man]       |
| Voids (RA) and daily summaries (RC)       | `sendSummary`: answers with a ticket. `getStatus(ticket)`: 0 processed, 98 in process, 99 with errors                                                                  | [official] [Programmer's manual][man]       |
| "Did this number arrive?"                 | `getStatusCdr` by RUC, type, series and number                                                                                                                         | [official] [Programmer's manual][man]       |
| Sender's guides                           | A separate REST API: OAuth token with the `client_id` and `client_secret` created once in the SOL menu, plus the SOL user                                              | [official] [Guide services manual][man-gre] |
| Login                                     | WS-Security: RUC followed by a **secondary** SOL user, and its password                                                                                                | [official] [Programmer's manual][man]       |
| Tests                                     | `e-beta.sunat.gob.pe`, user RUC + `MODDATOS`, no registered certificate needed. It checks the XML. **Nothing found about a test environment for guides** [unconfirmed] | [official] [Programmer's manual][man]       |

### Certificate

- It must be X.509 v3, carry the company's RUC, be valid, and be registered in the SOL menu ([official][man]).
- The company can keep using its current one while it is valid.
- SUNAT gives a free one, the **CDT**, until **2027-12-31**, at most two per company. Among other conditions: net income of
  2019 up to S/ 1,260,000, an active RUC, no valid CDT already, and not being registered as PSE or OSE ([official][cdt]).
  Its validity is **[unconfirmed]**.
- Large taxpayers must use an OSE instead: those who were "principal taxpayers" at the end of 2019 with
  2018 income of 300 UIT or more ([official][ose-who]). **Confirm that the company is not one of them.**

### What we take on without a provider

- **Secrets.** The certificate, its password, the SOL password and the guide credentials are stored
  encrypted per company, never in the repository, logs or error messages, and never returned by the API (only the ID of
  the guide credentials, which opens nothing alone).
- **Certificate expiry.** Alert 60, 30, 15 and 7 days before (D5). An expired one stops every document.
- **Retries** when SUNAT is down, with the rules of section 4. Nobody queues for us.
- **Files.** We keep the signed XML and the CDR (R21), draw the PDF ourselves and serve the download page (R22).
- **SUNAT's rule changes.** The validation file and the 2027 changes are ours to follow.

### How SUNAT's answers map to section 4

This is **our reading**, proven only in part: see the start of this page.

| SUNAT answers                                              | Our outcome                                                                                              |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| CDR with code 0, or 4000 and above                         | `accepted`, with its observations (R5)                                                                   |
| CDR with code 2000-3999                                    | `rejected`, the number is used up (R3), except the "already registered" codes. In a void, `not_reported` |
| Fault about the document or its file, up to 1999           | `not_reported` (R4), except the "already registered" codes: `already_registered`                         |
| Fault 2000-3999                                            | `rejected`, without a CDR, except the "already registered" codes                                         |
| Fault about the user, password, permissions or certificate | `account_blocked`                                                                                        |
| Fault that says the service is unavailable, or HTTP 429    | `not_reported`, retryable                                                                                |
| HTTP 401 without SOAP                                      | Try again for some seconds; if it lasts, `account_blocked`                                               |
| Ticket in process (98)                                     | `processing`                                                                                             |
| Ticket finished, but its CDR is missing or unreadable      | `unknown`: ask for the ticket again, because the CDR must be kept (R21)                                  |
| Timeout, cut connection, HTTP 5xx or an unreadable answer  | `unknown`: ask `getStatusCdr` before any resend, except for boletas (section 4)                          |
| A lookup that fails, whatever the code                     | `unknown` or `account_blocked`, never `not_found` nor `not_reported`                                     |

**Who we send to** depends on the Worker (`einvoicing/create.ts`): a fake in development and previews, SUNAT's test service
in staging, and the real one only in production with the secret `ERP_SUNAT_PRODUCTION`. The README of the API explains it.

When the CDR blames the company or its certificate (2010-2012, 2104, 2107, 2325-2328), that document is `rejected` with
`accountProblem`: the caller must pause the company, or every queued document would lose its number too. Any outcome may bring a
`receipt`: keep it.

**After changing the certificate**, the files already signed still carry the old one. The next send signs the document again
with its same number, and keeps both files. A factura in `unknown` is looked up first. A boleta cannot be, so the new file goes:
if SUNAT had accepted the first one, it answers that the number is already registered.

**What the caller must check before sending**, because neither the adapter nor the fake can know it:

- **Void notice (D4):** every document has the issue date that the notice says (`documentsDate`, R12), and none is in another
  open notice.
- **Credit note (D2, D4):** its factura is `accepted` (R14). SUNAT rejects the note otherwise, and its number is used up.
- **Certificate:** it is valid today and carries the company's RUC. `readCertificate` gives both.

- **Boletas go one by one** (`boletaChannel: "individual"`), so their deadline is 5 days (R2). The daily summary is
  only for voiding them, or as a last resort on days 6 and 7 (not built).
- The adapter saves the signed XML **before** sending, and a resend uses that same file. So here we do know the hash
  beforehand, and compare it with the one in the CDR, if it brings one, to know if a document is ours.
- **Boletas cannot be looked up**: the manual limits the service to series that start with F ([official][man], annex 2).
  Section 4 says what to do instead.

### Living with the current system

Both systems can send for the same RUC during the change only if **each has its own series**, so they can never issue the
same number. The new system must not reuse the current ones.

Void notices share one count per day and RUC (`RA-20261230-1`), whatever the series. While both systems work, the new one
must number its own from a range that the current one does not reach, e.g. from 50001.

### If the owner ever wants a provider

Section 4 keeps the rest of the ERP independent, so it would be another adapter. Compared on
2026-12-29: Nubefact from S/ 70 a month up to 500 documents ([provider][nube-price]), FACTO about S/ 184
([provider][facto-price]), Billme from S/ 25 but with our own certificate ([provider][billme]), Bizlinks without a public price.
**The owner discarded them for their cost.**

## 2. Rules the code must enforce

"Day" is a calendar day in Lima. A deadline of N days counts from the day after the issue date:
a factura of the 10th can be sent until the 13th.

### Sending

| #   | Rule                                                                                                                                                                                                                                                        | Source                                                                                |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| R1  | A factura and its notes are sent on the issue date or within **3 days**. After that, what is sent **is not a factura**, even if the customer already has it.                                                                                                | [official] [RS 000003-2023][rs3]; kept in [RS 000048-2026][rs48], 2026-03-26          |
| R2  | A boleta and its notes are sent one by one within **5 days**, or in a daily summary within **7 days**. After day 5 only the summary is left.                                                                                                                | [official] [RS 114-2019][rs114], [SUNAT, OSE page][ose]                               |
| R3  | A **rejected** factura or note is not valid and its **number is used up**. Issue a new one with a new number. **Not so in a rejected daily summary**: its boletas count as not reported, keep their numbers, and the whole summary is fixed and sent again. | [official] [Programmer's manual][man], [FAQ][faq], [OSE page][ose]                    |
| R4  | An **exception** (codes 0100-1999) means the document was **not reported**. Fix it and send it again with the same number. **Except the "already registered" codes** (0402, 1032, 1033; full list in section 4): there SUNAT does have that number.         | [official] [Programmer's manual][man]; code texts as listed by [Nubefact][nube-codes] |
| R5  | Codes 4000 and above are observations: the document **is accepted**. Keep and show them.                                                                                                                                                                    | [official] [Programmer's manual][man]                                                 |
| R6  | Series have 4 characters: facturas start with F, boletas with B, sender's guides with T (SUNAT's portal uses E). Numbers have up to 8 digits and start at 1.                                                                                                | [official] [FAQ][faq] (old, undated); T: [provider][nube-gre]                         |

### Contents

| #   | Rule                                                                                                                                                                                                  | Source                                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R7  | A factura needs the customer's RUC.                                                                                                                                                                   | [official] [RCP art. 8, 1.8][rcp3]                                                                                                                                        |
| R8  | A boleta **above S/ 700** needs the customer's full name and the type and number of their ID. The same applies if the customer asks for it. Exactly S/ 700.00 does not.                               | [official] [RCP art. 8, 3.10][rcp3] (RS 303-2018, in force since 2019-01-01)                                                                                              |
| R9  | From **2027-01-01**, a product code that is not 8 digits of Catalog 25 gets the document **rejected** (3496). A **missing** code does not. Send a code only when it is valid; otherwise leave it out. | Invalid code: [third party] [KOM][kom-code], [JDM][jdm], both citing SUNAT's [validation file][val], which we could not open. Not a minimum requirement: [official][code] |

### Credit notes and voids

| #   | Rule                                                                                                                                                                                                                                           | Source                                                                                       |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| R10 | A void (baja) is only for a document **never given to the customer**, and a factura must also be accepted. A boleta that was numbered but never sent can also be reported as "anulado". If the customer has it, the only way is a credit note. | [official] [FAQ][faq], [Operations page][oper], [OSE page][ose], [RS 114-2019][rs114]        |
| R11 | From **2027-01-01** the void is sent within **7 days of the document's date**. Until then the 7 days count from SUNAT's acceptance. **Enforce the new, stricter rule from the start.**                                                         | [official] [SUNAT, changes for 2027][c27], updated 2026-12-14; [RS 000048-2026][rs48]        |
| R12 | A factura is voided with a "comunicación de baja". A boleta is voided by sending it as "anulado" in the daily summary of its issue date. One notice only holds documents of the same day.                                                      | [official] [RS 114-2019][rs114], [OSE page][ose]                                             |
| R13 | From **2027-01-01** a credit or debit note changes **only one** document.                                                                                                                                                                      | [official] [SUNAT, changes for 2027][c27]; [annex of RS 000048-2026][an48], annexes V and VI |
| R14 | A credit note for a factura needs that factura **accepted** by SUNAT, and any note needs the original already **given** to the customer.                                                                                                       | [official] [Issuer system page][see], [RCP art. 10, 1.3][rcp3]                               |
| R15 | A credit note goes to the same customer as the original.                                                                                                                                                                                       | [official] [RCP art. 10, 1.3][rcp3]                                                          |
| R16 | A discount given **after** the sale cannot be done with a credit note on a final consumer's boleta. Returns and cancellations can.                                                                                                             | [official] [RCP art. 10, 1.1 and 1.4][rcp3]                                                  |

A credit note that corrects the customer or the description has its own deadline: the **15th business
day** of the month after the document ([official][nc15]). Other SUNAT pages
say the 10th ([credit notes][nc]), so warn from the 10th and block **after** the 15th until the accountant confirms.

### Despatch guides

| #   | Rule                                                                                                                                                                                                                                                                                                                 | Source                                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| R17 | The sender's guide is issued and sent **before** the goods leave, and they may leave only once SUNAT has **accepted** it. It must also be sent by the **day after its issue date**: later it is not a guide. The day-after part comes from SUNAT's training slides; the resolution points to another article for it. | [official] [RS 000123-2022][rs123], [slides][slides], [Guide page][gre]                  |
| R18 | Moving goods between two branches needs a guide (reason 04, "Traslado entre establecimientos de la misma empresa"). Within one address it does not.                                                                                                                                                                  | [official] [RCP art. 18-19][rcp5], [annex of RS 000240-2024][an240], [Guide FAQ][grefaq] |
| R19 | A guide can only be voided before the move starts, or if the recipient changes before arrival. Never once a "guía por evento" exists. The void is done **in SUNAT's portal with the SOL key**.                                                                                                                       | [official] [RS 000123-2022][rs123], [Guide FAQ][grefaq]                                  |
| R20 | Private transport needs the plate, and the driver's ID, name and licence. Public transport needs the carrier's RUC. One guide per recipient, arrival point and vehicle.                                                                                                                                              | [official] [RS 000123-2022][rs123], [Guide page][gre]                                    |

### Keeping files

| #   | Rule                                                                                                                                                                                                                   | Source                                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| R21 | The company must keep its documents, CDRs, summaries and voids. The PSE does not take over that responsibility. We store the XML and the CDR in Postgres as soon as they exist, so they are in the nightly backup too. | [official] [RS 199-2015, art. 3][rs199], [Operations page][oper] |
| R22 | The customer must be able to download the document from a web page, behind some identification, for **at least one year**.                                                                                             | [official] [Operations page][oper], [Boleta page][bol]           |

### The 2027 changes, settled

[RS 000048-2026][rs48] was going to apply from 2026-08-01. [RS 000143-2026][rs143] (2026-07-29) moved it
to **2027-01-01**, and some parts to 2027-04-01 that do not affect us (new kinds of issuers). Why
the sources disagreed:

- **One document per note** is not in the resolution's articles but in its **annexes**, and SUNAT's
  summary page says it outright. Treat it as certain.
- **The product code** is in neither. It comes from SUNAT's validation rules, a separate file.

## 3. No internet, or the provider is down

They are different cases:

- **SUNAT or the provider is down, the store has internet.** The document has its number and waits.
  There are 3 days for a factura (R1). Until SUNAT accepts it, show it as pending, not as valid.
- **The store has no internet.** The rule is that the document is issued and given **when the
  goods or the payment change hands, whichever comes first** ([official][rcp1], RCP art. 5). The only
  replacement SUNAT describes is a **pre-printed contingency form**, authorized beforehand, when the
  cause is outside the issuer's control, reported within 7 days ([official][cont], updated 2025-07-08).
  Its example is a power cut. That a simple internet failure counts is **[unconfirmed]**.

**TicketYa's sale note does not replace a boleta or factura.** The plan (sell offline, issue on
reconnecting) works technically but leaves the customer without a tax document for that time. For
the accountant: keep contingency forms in each branch, issue from SUNAT's app or portal with mobile
data, or accept the gap.

What this asks of the code:

- The document's issue date is the day it is **issued**, not the day of the sale, unless the
  accountant says otherwise. Keep both dates.
- D2 needs a way to record a contingency form (its own series, number and date) so its sale never
  gets a second document, and to **report it to SUNAT within 7 days**, with D5's alerts. SUNAT may refuse to authorize
  more forms if earlier ones were not reported ([official][cont]). The customer already has a valid document:
  only its **report** can be late, and it is never `expired` nor replaced.
- The same applies to guides: when a guide cannot be issued for reasons outside the company's control, a
  pre-printed contingency guide is allowed ([official][rs123]). D6 records its series, number and date, lets
  the goods leave with it, and never issues a second guide for that move.

## 4. Provider-neutral interface (D3, D4, D6)

> "Provider" below means whoever is on the other side: today, SUNAT itself. Sending facturas and boletas is built
> (`apps/erp-api/src/einvoicing/sending.ts` has the rules) and tested with the fake adapter, and by hand against SUNAT's test service.
> The guide's XML and its checks are built too (`guide.ts`, `sunat/guide-ubl.ts`), and checked only against the UBL 2.1
> schema: no test environment was found for guides, so SUNAT has not seen one.
> The client of SUNAT's service of guides (`sunat/guide-provider.ts`, `sunat/guide-rest.ts`) is tested only with answers
> written by us from its manual. It has its own switch, `ERP_SUNAT_GUIDES_PRODUCTION`, which is off everywhere.
> The queue sends the guides (`guiding.ts`), and has only been tested with the fake: see "Sending a guide" below.
> Guides of a sale, of a transfer between branches or of another reason can be issued (`services/despatch-guides.ts`).
> What needs attention is shown on the ERP, most urgent first (`services/sunat-attention.ts`), and saved once for each
> reason in `sunat_alert` (`services/sunat-alerts.ts`), after each answer and in every scheduled run. Nobody is told outside
> the ERP yet: that is what a provider of emails would read.
> The same screen has the voids that failed, need a fix or have waited for a day (`voids`). They are not in `sunat_alert` yet.
> Nor are the guides that SUNAT did not accept, or has not accepted 5 minutes after they were issued (`guides`). One that is over stays until its owner closes it.
> Voids of facturas and boletas are built (`voiding.ts`), and accepted by the test service when sent by the adapter alone.
> Closing by hand is built too, for a document (`services/close-document.ts`): it gives back the goods and the debt, and then the
> sale can be issued again; for a void (`services/close-void.ts`); and for a guide (`services/close-guide.ts`).
> Still a design: the contingency guide, the document that replaces another without moving stock again
> (below), and checking a closed one again during the 7 days after.

One interface, in [`apps/erp-api/src/einvoicing/provider.ts`](../../apps/erp-api/src/einvoicing/provider.ts), with its
requests in `request.ts`. Nothing outside the adapter knows SUNAT's field names, codes or URLs,
except `apps/erp-web/src/lib/sunat-errors.ts`, which explains the common codes to people. Development and tests use a
fake adapter that can produce every outcome.

- **Two steps.** `prepare` checks the data, builds the XML and signs it, without calling anyone. `issue` sends that file.
  Whoever calls stores the file in between, so a resend always uses the same one. Voids do the same with `prepareVoid` and `void`.
- **Outcomes of a send:** `accepted`, `processing`, `rejected` (number used up, R3), `not_reported` (SUNAT does not have it, R4),
  `account_blocked`, `already_registered` and `unknown`. A lookup can also say `not_found` or `voided`.
- **`already_registered` is new** compared with the first design, where it was `unknown`: the caller needs to tell it from a
  timeout, and must not read SUNAT's codes to do so.
- **Boletas cannot be looked up.** SUNAT's service only answers for facturas and notes whose series starts with F
  ([official][man], annex 2). `getStatus` says `unknown` for a boleta, never `not_found`. After a timeout, **send the same
  file again**: SUNAT accepts it, or answers `already_registered`, which for a file we had already sent means that it
  arrived. If it is also `invalid`, SUNAT has it as rejected or voided and a person must look.
- **`registered` often carries only the customer**: SUNAT's receipt does not repeat the total, and that of its test
  service has no hash. Then the proof that the document is ours is that we had already sent that number.
- **SUNAT accepts or refuses a void notice as a whole**, up to 500 documents of one day. One document per notice keeps a
  wrong one from stopping the others. A void's `already_registered` says `what` SUNAT had: a void of the document, or just a
  notice with that number, which may be another system's and proves nothing.

A number belongs to one document forever. When a daily summary is rejected, its boletas are `not_reported`, **not**
`rejected` (R3).

### States of a document

| State                                                      | Means                                            | Goes to                                                                                                                      |
| ---------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `pending`                                                  | Has its number, waiting to be sent or resent     | `sending`, `cancelled`, `expired`, or what `getStatus` answers before a resend                                               |
| `sending`                                                  | One worker is sending it                         | `accepted`, `processing`, `unknown`, `rejected`, `needs_fix`, `pending`, `conflict`                                          |
| `processing`                                               | The provider has it, SUNAT has not answered      | `accepted`, `rejected`, `unknown`, `needs_fix`, `pending`, `conflict`, `voided`; by a person, `expired` or `cancelled`       |
| `unknown`                                                  | We do not know if it arrived                     | The same, and `processing`                                                                                                   |
| `needs_fix`                                                | Not reported because of its data                 | `pending` once a person corrects it, same number; `cancelled`, `expired`, `superseded`                                       |
| `conflict`                                                 | SUNAT has **another** document under this number | `accepted` or `voided`, if a person confirms it is ours; `superseded`                                                        |
| `accepted`                                                 | **SUNAT** accepted it                            | `voided`                                                                                                                     |
| `rejected`, `expired`, `cancelled`, `superseded`, `voided` | Final. The number is never used again            | None, except `expired` or `cancelled` found accepted later, and `rejected` closed by a person as `cancelled` or `superseded` |

- A guide that is `rejected` or `expired` is closed by a person as `cancelled` or `superseded`, which gives its goods
  back. After its last day, one that SUNAT may have is closed as `expired`, `cancelled` or `superseded`, a day after the
  last send that got a ticket.
- `not_reported` leads to `pending` if retryable, to `needs_fix` if not. `account_blocked` leads to `pending` with the
  tenant paused. A lease that runs out leads to `unknown`.
- **`expired` and `cancelled` need proof that nobody will send it later**: `getStatus` must have answered
  `not_found` at least 5 minutes after the last send that may have arrived, or no send may have arrived. If the provider holds it and may still deliver it, keep it as `processing`
  and alert. `expired` also needs its sending deadline to have passed (R1, R2, R17). When the provider cannot give that
  proof, a **person** may close the document after looking the number up in SUNAT's portal, with who, when and why saved.
  Not in SUNAT today does not mean never: do it only after the deadline or once the provider has withdrawn it, and keep
  checking the number once a day for 7 days, as for every document closed after a send. If SUNAT accepts it later, it goes
  back to `accepted` with an alert: void or credit it by the tree below, **without** touching stock or debt, which were
  already reversed or taken over by its replacement.
- `cancelled`: the sale was cancelled **and the customer never got the document**, or the goods left with a contingency guide, before SUNAT had the document. A
  cancelled boleta **may** also be reported as "anulado" (R10); the accountant says if it should.
- `superseded`: a person decided to issue the sale under a new number, after a `conflict`, a rejection or wrong data.
- Replacing a `rejected`, `expired` or `superseded` document creates a **new document linked to the old one**, one at
  most. It must **not move stock again**, because the goods left once, and it **takes over the debt and payments** of the
  old one instead of creating new ones. The same applies when the sale stands but its document was voided or fully credited,
  for example for a wrong RUC: a new document, and no stock or debt reversed.
- Goods leave only with an `accepted` guide, or with a contingency guide (section 3). The contingency
  guide is recorded at once and stops any resend of the electronic one. If that one may still reach SUNAT, alert: a person
  settles it with SUNAT when it is back.

**A void is its own record**, linked to the document, with its own states (`pending`, `sending`, `processing`, `unknown`,
`needs_fix`, `done`, `refused`, `late`), attempts and deadline (R11). The document stays `accepted` until its void is `done`,
and only then becomes `voided`.

- A void refused for its own data goes to `needs_fix`: correct it and send it again while the 7 days last.
- Notices are numbered from 50001 each day, one count for facturas and one for boletas. A number that SUNAT already has is
  changed for the next one: a second notice of the same document does no harm, and its answer is about the document.
- A notice may be delivered twice. If the second one is refused, for example for the 7 days, while the first may still be
  processed, the void is tried once more before it ends as `refused`.
- `refused` (SUNAT says the document cannot be voided) and `late` (the 7 days are over and no notice may have reached
  SUNAT; one in `needs_fix` is only looked at when a person tries it again) alert: what is left is a credit note. A void still in progress never becomes `late`
  by itself: a person closes it as `done` or `late` after looking in SUNAT's portal (`services/close-void.ts`). As `late`,
  only a day after a notice whose ticket SUNAT has not settled, or half an hour after one it never answered: until then it
  could void the document. If it does it later, that person closes the same void as `done`.
- **One at a time**: while a void is unresolved, no credit note or second void for that document, and while a credit note is
  unresolved or accepted, no void. Before issuing a credit note, check **under a lock** that it plus
  the document's other credit notes, accepted or unresolved, do not exceed the document, by line and in total. Otherwise
  SUNAT could reverse the same sale twice.
- A guide is voided in SUNAT's portal, by a user with permission. The owner records it here (`services/close-guide.ts`) and
  the guide becomes `voided`, unless a standing factura or boleta invoices it.

If a lookup finds `voided` a document that we did not void (somebody used SUNAT's portal, or its void was lost with a database), it
ends in `conflict` and alerts: a person says whether the sale stands, and closing it by hand gives back the goods and the debt.

**Stock and balances are reversed once per void or credit note**, always with new records, when SUNAT accepts it:

- Only what that document credits, and never more than what **the sale** moved and has not been returned yet. A sale can
  have several credit notes, and its stock may have been moved by a guide or by the document this one replaced.
- A return moves stock; a price correction does not.
- Credit notes themselves are **not voided** in the first version: it would mean undoing a return. Issue what corrects them.
- Voiding a factura made from a guide does not return stock by itself: the goods left with the guide. A person says whether
  they came back.
- If the sale is cancelled and its document is `rejected`, `expired`, `cancelled` or `superseded`, there is nothing to void,
  but the stock and the debt still have to be reversed, once.

### Sending, errors and timeouts

1. Take the number and save the document as `pending` in one transaction. Never call the provider inside it.
2. Mark it `sending` with a lease, so that only one worker sends it. Save the attempt **before** the
   call: a crash then shows as an attempt without a result. As attempts cannot be updated, the result is
   a second row.
3. Save the exact payload. An automatic resend uses the **same payload and number**, never one rebuilt
   from current data. Only a correction from `needs_fix` makes a new payload, and both are kept.
4. Call with a time limit (start with 30 seconds). Then act. The first row that matches wins:

| Result                                                                                                                                                                           | Outcome                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Accepted, with or without observations (4000 and above)                                                                                                                          | `accepted`. Check `registered`, then store the CDR, as for `rejected` and voids.                                                                                                                                                                       |
| Timeout, cut connection, 5xx or unreadable answer                                                                                                                                | `unknown`                                                                                                                                                                                                                                              |
| "Already registered": 0402, 1032, 1033, 1084, 2109, 2223, 2282, 2403, 2657, 2987. For voids: 2106, 2323, 2324                                                                    | `already_registered`. **Not a failure**: ask. If the lookup only repeats the same code: `conflict`, or for a void, a person marks it `done` after checking.                                                                                            |
| Already being processed: 0140                                                                                                                                                    | `processing`                                                                                                                                                                                                                                           |
| 401, 403, unpaid account, SUNAT user or profile (0101-0106, 0111-0113), PSE not authorized (0154), the company or its certificate, as a fault (2010-2012, 2104, 2107, 2325-2328) | `account_blocked`: pause **all** sending for the tenant and alert once. A person resumes it after fixing the cause.                                                                                                                                    |
| 429, or a failure on SUNAT's side: 0100, 0109, 0110, 0130-0135, 0138, 0200, 0201, 0250, 0251, 0303, 0304                                                                         | `not_reported`, retryable                                                                                                                                                                                                                              |
| Invalid data or file: the provider's validation, 0151-0161, 0202-0204, 0252, 0300-0302, 0305, 0306, 0403, 0404, 1000-1999                                                        | `not_reported`, not retryable. Alert.                                                                                                                                                                                                                  |
| 2000-3999                                                                                                                                                                        | `rejected`. Alert: a person fixes the data and issues a new document. **For a void or a summary**: `not_reported`, not retryable, because the notice can be corrected and sent again; `refused` only if SUNAT says that the document cannot be voided. |
| Anything else                                                                                                                                                                    | `unknown`, and alert. Never guess "rejected".                                                                                                                                                                                                          |

Code texts come from the lists of [Nubefact][nube-codes] and [APISUNAT][api-codes], third-party copies of SUNAT's that we
could not read to the end. **D3 must take the list from SUNAT's [validation file][val]** and look for any other code that
means "already registered": taking one of those for a rejection issues a second factura.

**Before any resend**, call `getStatus`:

| `getStatus` answers                                               | Do                                                                                                                  |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Accepted, rejected or voided, and `registered` (if any) is ours   | Take that state. Do not send.                                                                                       |
| Accepted or voided, and another document or not enough to compare | `conflict`: stop and alert.                                                                                         |
| Processing                                                        | Take it. Do not send.                                                                                               |
| `not_reported`, retryable                                         | Resend the same payload, unless the provider retries by itself.                                                     |
| `not_reported`, not retryable                                     | `needs_fix`                                                                                                         |
| `not_found`                                                       | Wait at least 5 minutes from the last attempt, because it may still be on its way, ask again, and only then resend. |
| It fails too, for a factura or its notes                          | Stay `unknown`                                                                                                      |
| `unknown`, for a boleta or its notes                              | SUNAT cannot be asked: wait 5 minutes and send the same file again                                                  |

**After a correction, or after a person resumes the tenant, send once without obeying an earlier error**: only an answer that
SUNAT has the document stops that send. Otherwise the provider's stored error would block it
forever.

`registered` is ours when it has the hash of a file we signed. Without a hash, when every value given matches ours, and the
total and the date (for guides, the recipient and the date) were given, or we had already sent that number. A boleta without a customer matches one without a customer. A different hash
is always another document. Two equal anonymous boletas, or two guides of one day, would
still match, so "already registered" on a number **we never sent before** is always a `conflict`.

How it is built, where the tables leave room:

- **"We had already sent it"** means that an earlier send has no answer, or got `unknown` or `processing`. One that SUNAT
  refused does not count: if it then says that the number is taken, it is somebody else's.
- A new file for the same number is signed only after a correction or with a new certificate.
- An answer about a certificate or a login that the owner has already replaced does not pause the business.
- A login refused in a lookup pauses nothing, because it may only fail there. The next send says if it is the account.
- A resend refused because of the certificate leaves the document `unknown` if the first send may have arrived.
- A lookup is also a row of the history. For a factura, `already_registered` asks at once whose it is.
- `unknown` for a factura in SUNAT's test service, which has no lookups, follows the rule of the boletas.
- A rejection caused by the certificate or the company (`accountProblem`) stands, and pauses the business.
- A person can ask for a try now, or after fixing a `needs_fix`. It never skips the lookup nor the five minutes.
- A business that cannot send yet (no certificate, or production without `ERP_SUNAT_PRODUCTION`) keeps its documents `pending`.
  Saving a certificate tries them at once; the scheduled run, three times a day.

**Never take a new number automatically**: that is how a sale ends up with two facturas. Only a person does it, from
`rejected`, `expired` or `conflict`.

`processing` and `unknown` are checked, and `pending` is retried, after 1, 5, 15 and 60 minutes, then hourly in opening
hours (Neon must be allowed to suspend). **While anything is unresolved, also check once on days the store is closed**,
because deadlines count them. Alert (D5) after the first failed hour and again when one day is left; for guides, alert at
once, because the goods are waiting. These times and the 30 seconds are our proposal, not a provider's requirement.

A void follows the same steps with `getVoidStatus`. SUNAT answers voids and summaries with a ticket
([official][man]), so expect `processing` first, and save the ticket.

#### Sending a guide

- SUNAT gives a ticket, saved with the attempt. It is asked for at once, and then at the usual times.
- There is no lookup by number. When a send got no ticket, or SUNAT still does not know the ticket after 5 minutes, the
  same file goes again. If SUNAT then says that it already has the guide, it is ours, and it is `accepted` without its CDR.
  "Already registered" without an earlier send that may have arrived is a `conflict`.
- **Nothing is sent after the last day** (R17) unless an earlier send may have arrived. It ends as `expired`, and a
  person issues another one.
- A login refused for a ticket pauses the guides, because it is the same one of the sends. A ticket that ended
  with a problem of the account pauses them too, and after resuming the file is sent again.
- Guides pause and resume apart from the other documents.
- **The QR comes from SUNAT, inside the CDR** with which it accepts the guide ([official][rs123], which changes article 35 of
  RS 000097-2012). So there is no paper before that. It is an address, `https://e-factura.sunat.gob.pe/...?hashqr=...`; which
  element has it is **[unconfirmed]**, so `guideQrOf` looks for the address in the whole CDR.
- On the road, the driver shows the QR, on paper or on a screen, **or** tells the inspector the RUC of the sender and
  the series and number of the guide (the same resolution, article 6 of RS 000255-2015). So if a CDR brings no address, the guide is
  printed without a QR, saying that.
- **Without the CDR nothing is printed**, even if the guide is `accepted` (SUNAT said that it already had it): the same
  article only supports the move of whoever has the accepted CDR. The ERP cannot ask for a lost one yet.
- **SUNAT's answer moves no stock.** The goods of a guide that was refused stay out until a person says what became of
  them. The owner does it when closing the guide (`services/close-guide.ts`). The
  contingency guide is not built yet.

### Void or credit note? (D4, E6)

```
Has SUNAT accepted it?
├─ No, it is final (rejected, expired...) ─► no void or credit note. Replace it if the sale stands;
│                                            if not, reverse stock and debt
├─ No, it never left us, and the customer
│  never got it ──────────────────────────► cancel it, and reverse stock and debt
├─ No, it is on its way, or was given ────► send it and wait. Do not void or credit something unresolved
└─ Yes
   ├─ Given to the customer? ─ yes ─► credit note (R10)
   └─ no, and no credit note exists
      ├─ within 7 days of its date ─► void (R11, R12)
      └─ later ─────────────────────► give it to the customer, then credit note (R14)
```

Printing it, or sending its link or PDF, counts as giving it. `document_delivery` keeps when that happened. The registers
of TicketYa print through `ErpCatalog.printDocument`, which saves it once per document. `document_link` keeps the link: a
page without an account, `/d/<token>`, that works until someone turns it off (R22). At a register it is nearly always
given, and nobody there can say that it was not, so **voiding a register sale always issues a credit note**, with reason
01, or 07 for what an earlier note left.

## 5. What each document needs

Our own fields, without the provider's names. The exact mandatory list comes from SUNAT's [validation file][val] and its beta service.

**All documents:** issuer RUC, branch's SUNAT establishment code (4 digits), type, series, number, issue
date and time, and a reference to our document id.

| Document            | Fields                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Factura, boleta** | Customer: ID type, number, name, address (R7, R8). Currency, and exchange rate if not PEN. Payment: cash, or credit with the amount and date of each instalment. Lines: our code, optional SUNAT code (R9), description, SUNAT unit, quantity, unit value without IGV, unit price with IGV, discount, IGV treatment, IGV, total. Totals: taxed, exempt, unaffected, free, discounts, IGV, total. If it applies: guide number, detraction. |
| **Credit note**     | Everything above, plus **one** affected document (type, series, number), reason code (Catalog 09: 01 cancellation, 06 full return, 07 return by line [provider][nube-man]) and reason text. Its series starts with F or B like that document. Lines and amounts only for what is credited.                                                                                                                                                |
| **Void**            | Document reference, its issue date, reason text.                                                                                                                                                                                                                                                                                                                                                                                          |
| **Sender's guide**  | Recipient. Reason (Catalog 20: 01 sale, 04 between branches). Start date. Gross weight and unit (KGM or TNE), number of packages. Origin and arrival: 6-digit ubigeo, address, establishment code when it is ours. Transport: public (carrier's RUC and name, date handed over) or private (plate, driver's ID, name, licence); category M1 or L vehicle flag. Lines: code, description, unit, quantity. Related documents.               |

For reason 04 the recipient is the company itself, and both establishment codes are mandatory ([annex 12][an123]).
SUNAT refuses a sale to the company itself and a carrier that is the sender ([codes 2554, 2555 and 2560][api-codes]): we check
those before sending. We build reasons 01, 04 and 13.

Sources: guide fields, [annex of RS 000108-2026][an108] (in force since 2026-06-01) and [RS 000123-2022][rs123].
Document fields, [Nubefact][nube-man], [Billme][billme-doc] and [FACTO][facto-doc] manuals, as a cross-check of what three APIs ask for.

**[unconfirmed]**, to check against SUNAT:

- That with a carrier SUNAT wants only the date it gets the goods (`cac:LoadingTransportEvent`), as the [annex][an108]
  says since 2026-06-01, and not the start date as well, which the system being replaced also sends.
- Whether a guide for "otros" (13) may have the company itself as its recipient. We let it through.
- Whether a rejected guide may reuse its number. The [programmer's manual][man] says yes, but it may describe the
  platform before 2022. Until tested, use a new number.
- In SUNAT's service of guides: whether a guide that is sent twice gets a second ticket or an error, what it answers to
  a ticket it does not know (we expect a 404 with its own text, or 0127), which codes come in `error.numError`, and whether its CDR names the guide as `T001-1`.

Rounding: amounts of a register sale come from TicketYa in céntimos and are not recomputed. The total
of the document must equal what the customer paid, so IGV is taken **out of** that amount, never added on top.
TicketYa has a setting per business, `prices_include_igv` (true by default), that nothing uses yet: if it is
false, **do not issue** until the owner decides how the register should charge IGV. Test that SUNAT's
tolerance accepts the derived values with real price combinations.

## 6. Open questions

**For the owner**

1. When does the current certificate expire, and does the company qualify for the free one (section 1)?
2. Is the company obliged to use an OSE (section 1)?
3. Do the register's prices always include IGV?

**For the accountant**

1. What does the customer get when a branch has no internet (section 3)?
2. If a sale is made offline and issued the next day, which issue date goes on the document?
3. Must a boleta that was numbered but never sent be reported as "anulado"?
4. Is showing the document to the customer enough to rule out a void (R10)? And after 7 days, is "give it, then
   credit it" right?
5. 10th or 15th business day for a correcting credit note?
6. Do any sales carry detraction, retention or perception?
7. Is a secret link enough "identification" to download a document (R22)? Today whoever has the link sees it: it
   cannot be guessed and can be turned off, but nothing else is asked.

**Only the real SUNAT can answer**, because its test service forgets every document

1. The codes that mean "already registered", and what `getStatusCdr` answers for each type of document.
2. Whether a resend of the same signed file after a timeout is recognised as the same document.

[nube-price]: https://www.nubefact.com/precios
[nube-man]: https://docs.google.com/document/d/1QWWSILBbjd4MDkJl7vCkL2RZvkPh0IC7Wa67BvoYIhA/edit
[nube-gre]: https://docs.google.com/document/d/1GCmIJNJVmuOD3LC0itdhdTu6260nJBIEmOwFdnIu5II/edit
[nube-codes]: https://www.nubefact.com/codigos-error-sunat/
[api-codes]: https://apisunat.net/errores-sunat
[facto-price]: https://factolatam.com/en-pe/precios/
[facto-doc]: https://factolatam.com/en-pe/documentacion/api/ejemplos/crear-documentos/
[billme]: https://www.billmeperu.com/
[billme-doc]: https://quinodevelop.gitbook.io/billme/uso-de-la-api/markdown/factura-boleta.md
[rs3]: https://www.sunat.gob.pe/legislacion/superin/2023/000003-2023.pdf
[rs48]: https://www.sunat.gob.pe/legislacion/superin/2026/000048-2026.pdf
[an48]: https://www.sunat.gob.pe/legislacion/superin/2026/anexo-000048-2026.pdf
[rs143]: https://www.sunat.gob.pe/legislacion/superin/2026/000143-2026.pdf
[c27]: https://cpe.sunat.gob.pe/cambios-para-2027
[rs114]: https://www.sunat.gob.pe/legislacion/superin/2019/114-2019.pdf
[rs199]: https://www.sunat.gob.pe/legislacion/superin/2015/199-2015.pdf
[rs123]: https://www.sunat.gob.pe/legislacion/superin/2022/123-2022.pdf
[an123]: https://www.normaslegalesonline.pe/imagenes//13/07/2022/1657738876418_R-123-2022-SUNAT-5.pdf
[an108]: https://www.sunat.gob.pe/legislacion/superin/2026/anexo-000108-2026.pdf
[an240]: https://www.sunat.gob.pe/legislacion/superin/2024/anexo1-000240-2024.pdf
[rcp1]: https://www.sunat.gob.pe/legislacion/comprob/regla/capituloI.pdf
[rcp3]: https://www.sunat.gob.pe/legislacion/comprob/regla/capituloIII.pdf
[rcp5]: https://www.sunat.gob.pe/legislacion/comprob/regla/capituloV.pdf
[ose]: https://cpe.sunat.gob.pe/informacion_general/operador_servicios_electronicos
[see]: https://cpe.sunat.gob.pe/sistema_emision/see_contribuyente
[oper]: https://orientacion.sunat.gob.pe/3529-operatividad
[bol]: https://cpe.sunat.gob.pe/tipos_de_comprobantes/boleta
[nc15]: https://orientacion.sunat.gob.pe/01-nota-de-debito-y-nota-de-credito-electronica
[nc]: https://cpe.sunat.gob.pe/tipos_de_comprobantes/nota_de_credito
[slides]: https://charlas.sunat.gob.pe/sites/default/files/2024-10/GRE.pdf
[gre]: https://cpe.sunat.gob.pe/tipos_de_comprobantes/guiaderemision
[grefaq]: https://cpe.sunat.gob.pe/node/122
[cont]: https://cpe.sunat.gob.pe/informacion_general/procedimiento_contingencia
[code]: https://cpe.sunat.gob.pe/informacion_general/codigoproducto
[val]: https://cpe.sunat.gob.pe/guias-y-manuales
[faq]: http://contenido.app.sunat.gob.pe/insc/ComprobantesDePago+Electronicos/FAQ_desde_sistemas_contrib.pdf
[man]: https://cpe.sunat.gob.pe/sites/default/files/inline-files/manual_programador%20(1).pdf
[kom-code]: https://kom.pe/codigo-de-producto-sunat-2027-que-cambia-en-tus-facturas-y-boletas/
[jdm]: https://jdm.com.pe/blog/codigo-producto-sunat-2027/
[man-gre]: https://cpe.sunat.gob.pe/sites/default/files/inline-files/Manual_Servicios_GRE%20(1).pdf
[cdt]: https://cpe.sunat.gob.pe/certificado-digital-tributario
[ose-who]: https://cpe.sunat.gob.pe/aliados/ose
