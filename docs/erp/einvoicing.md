# E-invoicing: provider and SUNAT rules

Research for ClickUp task D1, closed on 2026-12-29. It feeds D2 (facturas and
boletas), D3 (sending), D4 (credit notes and voids), D5 (alerts), D6 (guides) and
E6 (voiding a sale).

> **Pending, needs the owner.** No account was created and no provider was contacted.
>
> - [ ] Approve the provider and its cost (section 1).
> - [ ] Create the test account and accept its terms.
> - [ ] One accepted document of each type in the test environment: factura, boleta, credit
>       note, void and despatch guide. **None exists yet.**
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

## 1. Provider

**Recommendation: Nubefact, "Integración vía TXT-JSON" plan, from S/ 70 a month with IGV.** It is
the only one of the four where we could confirm a public price, an included certificate and
sender guides in the same plan. The first customer's volume is well under its
500 documents.

Its manual says it refuses a number sent twice (code 23) and finds a document by type, series and number,
which is what section 4 needs. **Check both in the test account**, and also that the lookup returns enough
to recognise our document, that Nubefact retries by itself (or accepts a resend) after a SUNAT outage, and that it takes an
issue date from the last 3 days. If it cannot do the first three, use FACTO. If
only the date fails, the owner decides, because pending documents would have to be re-dated. FACTO needs one more check: by default **it** assigns the number and
advises sending ours only in special cases ([provider][facto-seq]), while section 4 needs our number.

|                               | Nubefact                                                                                                                                                                | FACTO (Koywe)                                                                                                                                                                                                               | Billme                                                                               | Bizlinks                                           |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Role before SUNAT             | PSE and OSE [third party][kom-w]                                                                                                                                        | Reseller: the company authorizes **Efact** as its PSE [provider][facto-intro]                                                                                                                                               | **Neither PSE nor OSE**: sends with your certificate and SOL user [provider][billme] | PSE [provider][biz]                                |
| Documents                     | Facturas, boletas, notes, voids, sender guides [provider][nube-price]                                                                                                   | Facturas, boletas, notes, voids, guides [provider][facto-intro]                                                                                                                                                             | Facturas, boletas, notes, voids, guides [provider][billme]                           | Facturas and others; guides are a separate product |
| Price                         | **From S/ 70 a month or S/ 700 a year, IGV included** ("before S/ 118"), up to 500 documents [provider][nube-price]                                                     | Micro plan S/ 104 + API S/ 52 a month, **+ IGV** (about S/ 184). Limited by **amount sold**: API up to S/ 25,000 a month. Several branches may need the next plan, S/ 174 + 87 + IGV (about S/ 308) [provider][facto-price] | S/ 25, 60 or 130 a month, unlimited documents. IGV not stated [provider][billme]     | Not public                                         |
| Certificate                   | Included [provider][nube-price]                                                                                                                                         | [unconfirmed]                                                                                                                                                                                                               | You bring it [provider][billme]                                                      | [unconfirmed]                                      |
| Test environment              | Free sign-up gives a URL and token [provider][nube-int]                                                                                                                 | Public sandbox [provider][facto-box]                                                                                                                                                                                        | Free test keys [provider][billme]                                                    | [unconfirmed]                                      |
| Keeps the files               | 5 years [provider][nube-home]                                                                                                                                           | [unconfirmed]                                                                                                                                                                                                               | Emission log 40, 60 or 90 days [provider][billme]                                    | 5 years [provider][biz]                            |
| Repeats, timeouts, SUNAT down | Refuses a repeated number (code 23), looks up by type, series and number (24 if it does not exist) [provider][nube-man]. Whether it retries SUNAT by itself: not stated | **Best documented**: refuses a repeated `reference_number` and finds the document by it [provider][facto-good]; timeouts not covered                                                                                        | Not documented; has "get CDR" and ticket status [provider][billme-idx]               | Not documented                                     |
| Minimum term                  | Monthly or yearly; none stated. Refund within 7 days [provider][nube-price]                                                                                             | Monthly or yearly; none stated                                                                                                                                                                                              | Monthly; none stated                                                                 | Not public                                         |
| Several branches              | "Unlimited" users and locations are listed for its Online plan; **ask** for this one [provider][nube-price]                                                             | [unconfirmed]                                                                                                                                                                                                               | [unconfirmed]                                                                        | [unconfirmed]                                      |
| Extra companies (RUC)         | Not stated; ask                                                                                                                                                         | Not stated; ask                                                                                                                                                                                                             | By plan: 1, 3 or 6 production keys                                                   | Not public                                         |

Why not the others:

- **FACTO**: the limit is on the amount sold, so a good month costs more. Its documentation is
  the best, which makes it the fallback.
- **Billme**: cheapest, but we would hold the certificate and give a third party a SOL user.
  Nobody is accountable to SUNAT as a registered provider.
- **Bizlinks**: aimed at larger companies, no public price.

Nubefact's own page shows the S/ 70 of the task, but as "ahora desde" (now from), reduced from S/ 118:
**ask how long it lasts**. The cost of a document above 500 is not published.

What Nubefact's manuals ([documents][nube-man], [guides][nube-gre], labelled "beta") say that matters to D3 and D6:

| Nubefact answers                                                                             | Our outcome (section 4)                                                                                                                                                    |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `anulado: true` in a lookup                                                                  | Ask `consultar_anulacion`: `voided` only if SUNAT accepted the void. The manual does not say if the flag means requested or accepted                                       |
| `aceptada_por_sunat: true`                                                                   | `accepted`                                                                                                                                                                 |
| `aceptada_por_sunat: false`, no error yet                                                    | `processing`                                                                                                                                                               |
| `aceptada_por_sunat: false` with a SUNAT code, in `sunat_responsecode` or `sunat_soap_error` | What the code means in section 4's table, **never** `rejected` just for being there                                                                                        |
| `sunat_soap_error` without a code: it could not reach SUNAT                                  | `processing`, and the same for a SUNAT-side failure with a code: Nubefact already holds the number. **If the test shows that it does not retry by itself, resend instead** |
| 23, the number already exists                                                                | `unknown`: ask with `consultar_comprobante`                                                                                                                                |
| 24, it does not exist or was not sent                                                        | `not_found`                                                                                                                                                                |
| 20, 21, 22: wrong format, problem with the data, too late                                    | `not_reported`, not retryable                                                                                                                                              |
| 10, 11, 12, 50, 51: token, URL, headers, account suspended or unpaid                         | `account_blocked`                                                                                                                                                          |
| 40 or HTTP 500                                                                               | `unknown`                                                                                                                                                                  |

The left column is the manual's; the mapping is **our reading**, to prove in the test account. A guide has no
PDF, XML or CDR until SUNAT accepts it: ask with `consultar_guia`. It asks for the current
day as issue date, so a document left `pending` overnight may be refused. If so, a person gives it the new date from
`needs_fix`, and the customer must receive the new copy. The manual does not say how boletas reach
SUNAT, nor whether a stored document can be corrected and sent again with its number.

### Registering it with the customer's RUC

1. The owner enters SUNAT Operaciones en Línea with the SOL key, goes to "Comunicación de
   tercerización con PSE", "Altas / Bajas de PSE", and adds NUBEFACT S.A., RUC 20600695771.
   Then emails Nubefact. [provider][nube-alta]
2. The link works from the next calendar day. [official][see]

Can it coexist with the customer's current system?

- A company may have **one or more PSEs** at once. [official][rs199]
- Using a PSE while the current system sends directly with the company's own certificate is **[unconfirmed]**: the
  rule presents both as options and does not say whether they combine. Ask Nubefact.
- In any case **each system needs its own series**, so they can never issue the same number.
- After removing a PSE it may keep working until the 7th calendar day of the next month.
  [official][rs199]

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

| #   | Rule                                                                                                                                                                           | Source                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| R21 | The company must keep its documents, CDRs, summaries and voids. The PSE does not take over that responsibility. We store XML, CDR and PDF in our own R2 as soon as they exist. | [official] [RS 199-2015, art. 3][rs199], [Operations page][oper] |
| R22 | The customer must be able to download the document from a web page, behind some identification, for **at least one year**.                                                     | [official] [Operations page][oper], [Boleta page][bol]           |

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
  more forms if earlier ones were not reported ([official][cont]). Nubefact marks these with `generado_por_contingencia`
  and suggests a series that does not start with F or B ([provider][nube-man]). The customer already has a valid document:
  only its **report** can be late, and it is never `expired` nor replaced.
- The same applies to guides: when a guide cannot be issued for reasons outside the company's control, a
  pre-printed contingency guide is allowed ([official][rs123]). D6 records its series, number and date, lets
  the goods leave with it, and never issues a second guide for that move.

## 4. Provider-neutral interface (D3, D4, D6)

> This is a design, not tested against any provider. D3 turns each table into tests with the fake adapter, and corrects it
> with what the test account really answers.

One interface in `apps/erp-api`. Nothing outside the adapter knows the provider's field names, codes
or URLs. Development and tests use a fake adapter that can produce every outcome below.

```ts
type DocumentRef = {
  issuerRuc: string;
  type: "factura" | "boleta" | "credit_note" | "debit_note" | "despatch_guide";
  series: string;
  number: number;
};

// What SUNAT holds under that number, to prove it is ours. Guides have no total; null = not given.
type Registered = {
  total: string | null;
  customerId: string | null;
  issueDate: string | null;
  hash: string | null;
};

type SendOutcome =
  | { kind: "accepted"; registered: Registered; observations: Issue[]; files: FileRef[] }
  | { kind: "processing"; ticket?: string; registered?: Registered } // the provider may still deliver it
  | { kind: "rejected"; issues: Issue[]; files: FileRef[] } // SUNAT said no and the number is used up (R3)
  | { kind: "not_reported"; retryable: boolean; issues: Issue[] } // SUNAT does not have it (R4)
  | { kind: "account_blocked"; reason: string } // credentials, unpaid, PSE not authorized
  | { kind: "unknown"; reason: string }; // timeout, cut connection, unreadable answer

type StatusOutcome = SendOutcome | { kind: "not_found" } | { kind: "voided"; registered: Registered };

type VoidOutcome =
  | { kind: "voided"; files: FileRef[] } // the notice and SUNAT's receipt (R21)
  | { kind: "processing"; ticket?: string }
  | { kind: "refused"; issues: Issue[] }
  | { kind: "not_reported"; retryable: boolean; issues: Issue[] }
  | { kind: "account_blocked"; reason: string }
  | { kind: "not_found" }
  | { kind: "not_supported" } // guides (R19)
  | { kind: "unknown"; reason: string };

interface EInvoicingProvider {
  // How boletas reach SUNAT decides their deadline: 5 days one by one, 7 in a summary (R2).
  readonly boletaChannel: "individual" | "daily_summary";
  issue(document: IssueRequest): Promise<SendOutcome>;
  getStatus(ref: DocumentRef, ticket?: string): Promise<StatusOutcome>;
  // SUNAT groups voids by the document's issue date (R12).
  void(ref: DocumentRef, issueDate: string, reason: string): Promise<VoidOutcome>;
  getVoidStatus(ref: DocumentRef, ticket?: string): Promise<VoidOutcome>;
  getFile(ref: DocumentRef, file: "xml" | "cdr" | "pdf"): Promise<ReadableStream | null>;
}
```

`DocumentRef` identifies the document everywhere: a number belongs to one document forever. When a daily summary is
rejected, the adapter returns `not_reported` for its boletas, **not** `rejected` (R3): `retryable: false` for the ones
SUNAT names, `true` for the rest. If SUNAT names none, all are `false`.

### States of a document

| State                                                      | Means                                            | Goes to                                                                                                                |
| ---------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `pending`                                                  | Has its number, waiting to be sent or resent     | `sending`, `cancelled`, `expired`, or what `getStatus` answers before a resend                                         |
| `sending`                                                  | One worker is sending it                         | `accepted`, `processing`, `unknown`, `rejected`, `needs_fix`, `pending`, `conflict`                                    |
| `processing`                                               | The provider has it, SUNAT has not answered      | `accepted`, `rejected`, `unknown`, `needs_fix`, `pending`, `conflict`, `voided`; by a person, `expired` or `cancelled` |
| `unknown`                                                  | We do not know if it arrived                     | The same, and `processing`                                                                                             |
| `needs_fix`                                                | Not reported because of its data                 | `pending` once a person corrects it, same number; `cancelled`, `expired`                                               |
| `conflict`                                                 | SUNAT has **another** document under this number | `accepted` or `voided`, if a person confirms it is ours; `superseded`                                                  |
| `accepted`                                                 | **SUNAT** accepted it                            | `voided`                                                                                                               |
| `rejected`, `expired`, `cancelled`, `superseded`, `voided` | Final. The number is never used again            | None, except `expired` or `cancelled` found accepted later                                                             |

- `not_reported` leads to `pending` if retryable, to `needs_fix` if not. `account_blocked` leads to `pending` with the
  tenant paused. A lease that runs out leads to `unknown`.
- **`expired` and `cancelled` need proof that nobody will send it later**: `getStatus` must have just answered
  `not_found` **twice, 5 minutes apart**, or the document was never sent. If the provider holds it and may still deliver it, keep it as `processing`
  and alert. `expired` also needs its sending deadline to have passed (R1, R2, R17). When the provider cannot give that
  proof, a **person** may close the document after looking the number up in SUNAT's portal, with who, when and why saved.
  Not in SUNAT today does not mean never: do it only after the deadline or once the provider has withdrawn it, and keep
  checking the number once a day for 7 days, as for every document closed after a send. If SUNAT accepts it later, it goes
  back to `accepted` with an alert: void or credit it by the tree below, **without** touching stock or debt, which were
  already reversed or taken over by its replacement.
- `cancelled`: the sale was cancelled **and the customer never got the document**, or the goods left with a contingency guide, before SUNAT had the document. A
  cancelled boleta **may** also be reported as "anulado" (R10); the accountant says if it should.
- `superseded`: a person looked at a `conflict` and decided to issue the sale under a new number.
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
- `refused` (SUNAT says the document cannot be voided) and `late` (the 7 days are over and it is in `pending` or
  `needs_fix`, or `getVoidStatus` says `not_found`) alert: what is
  left is a credit note. A void still in progress never becomes `late`
  by itself: a person closes it as `done` or `late` after looking in SUNAT's portal.
- **One at a time**: while a void is unresolved, no credit note or second void for that document, and while a credit note is
  unresolved or accepted, no void. Before issuing a credit note, check **under a lock** that it plus
  the document's other credit notes, accepted or unresolved, do not exceed the document, by line and in total. Otherwise
  SUNAT could reverse the same sale twice.
- For a guide, a user with permission voids it in SUNAT's portal and records it here as `done`.

If a lookup finds `voided` a document that we did not void (somebody used the provider's panel), create its void as `done` and
alert: a person says whether the sale stands and needs a new document. Reversals follow from that void as usual.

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

| Result                                                                                                  | Outcome                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Accepted, with or without observations (4000 and above)                                                 | `accepted`. Check `registered`, then store the files in R2, as for `rejected` and voids. If a download fails, retry only the download.                                                                                                                 |
| Timeout, cut connection, 5xx or unreadable answer                                                       | `unknown`                                                                                                                                                                                                                                              |
| "Already registered": 0402, 1032, 1033, 1084, 2109, 2223, 2282, 2403, 2987. For voids: 2106, 2323, 2324 | `unknown`. **Not a failure**: ask. If the lookup only repeats the same code: `conflict`, or for a void, a person marks it `done` after checking.                                                                                                       |
| Already being processed: 0140                                                                           | `processing`                                                                                                                                                                                                                                           |
| 401, 403, unpaid account, SUNAT user or profile (0101-0106, 0111-0113), PSE not authorized (0154)       | `account_blocked`: pause **all** sending for the tenant and alert once. A person resumes it after fixing the cause.                                                                                                                                    |
| 429, or a failure on SUNAT's side: 0100, 0109, 0110, 0130-0138, 0200, 0303, 0304                        | `not_reported`, retryable                                                                                                                                                                                                                              |
| Invalid data or file: the provider's validation, 0151-0161, 0300-0302, 0305, 0306, 1000-1999            | `not_reported`, not retryable. Alert.                                                                                                                                                                                                                  |
| 2000-3999                                                                                               | `rejected`. Alert: a person fixes the data and issues a new document. **For a void or a summary**: `not_reported`, not retryable, because the notice can be corrected and sent again; `refused` only if SUNAT says that the document cannot be voided. |
| Anything else                                                                                           | `unknown`, and alert. Never guess "rejected".                                                                                                                                                                                                          |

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
| It fails too                                                      | Stay `unknown`                                                                                                      |

**After a correction, or after a person resumes the tenant, send once without obeying an earlier error**: only an answer that
SUNAT has the document stops that send. Otherwise the provider's stored error would block it
forever.

`registered` is ours when every value given matches ours, and the total and the date (for guides, the recipient and the
date) were given. A boleta without a customer matches one without a customer. Compare the hash only if an earlier answer
gave it: the provider signs, so we do not know it beforehand. Two equal anonymous boletas, or two guides of one day, would
still match, so "already registered" on a number **we never sent before** is always a `conflict`.

**Never take a new number automatically**: that is how a sale ends up with two facturas. Only a person does it, from
`rejected`, `expired` or `conflict`.

`processing` and `unknown` are checked, and `pending` is retried, after 1, 5, 15 and 60 minutes, then hourly in opening
hours (Neon must be allowed to suspend). **While anything is unresolved, also check once on days the store is closed**,
because deadlines count them. Alert (D5) after the first failed hour and again when one day is left; for guides, alert at
once, because the goods are waiting. These times and the 30 seconds are our proposal, not a provider's requirement.

A void follows the same steps with `getVoidStatus`. SUNAT answers voids and summaries with a ticket
([official][man]), so expect `processing` first, and save the ticket.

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

Printing it, or sending its link or PDF, counts as giving it. Store when that happened. At a register
it is nearly always given, so **"void the sale" in E6 normally means a credit note**.

## 5. What each document needs

Our own fields, without the provider's names. The exact mandatory list comes from its manual and test account.

**All documents:** issuer RUC, branch's SUNAT establishment code (4 digits), type, series, number, issue
date and time, and a reference to our document id.

| Document            | Fields                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Factura, boleta** | Customer: ID type, number, name, address (R7, R8). Currency, and exchange rate if not PEN. Payment: cash, or credit with the amount and date of each instalment. Lines: our code, optional SUNAT code (R9), description, SUNAT unit, quantity, unit value without IGV, unit price with IGV, discount, IGV treatment, IGV, total. Totals: taxed, exempt, unaffected, free, discounts, IGV, total. If it applies: guide number, detraction. |
| **Credit note**     | Everything above, plus **one** affected document (type, series, number), reason code (Catalog 09: 01 cancellation, 06 full return, 07 return by line [provider][nube-man]) and reason text. Its series starts with F or B like that document. Lines and amounts only for what is credited.                                                                                                                                                |
| **Void**            | Document reference, its issue date, reason text.                                                                                                                                                                                                                                                                                                                                                                                          |
| **Sender's guide**  | Recipient. Reason (Catalog 20: 01 sale, 04 between branches). Start date. Gross weight and unit (KGM or TNE), number of packages. Origin and arrival: 6-digit ubigeo, address, establishment code when it is ours. Transport: public (carrier's RUC and name, date handed over) or private (plate, driver's ID, name, licence); category M1 or L vehicle flag. Lines: code, description, unit, quantity. Related documents.               |

Sources: guide fields, [annex of RS 000108-2026][an108] (in force since 2026-06-01) and [RS 000123-2022][rs123].
Document fields, [Nubefact][nube-man], [Billme][billme-doc] and [FACTO][facto-doc] manuals, as a cross-check of what three APIs ask for.

**[unconfirmed]**, to check in the test account:

- For reason 04, that the recipient is the company itself. Nubefact calls the establishment codes conditional.
- Whether a rejected guide may reuse its number. The [programmer's manual][man] says yes, but it may describe the
  platform before 2022. Until tested, use a new number.

Rounding: amounts of a register sale come from TicketYa in céntimos and are not recomputed. The total
of the document must equal what the customer paid, so IGV is taken **out of** that amount, never added on top.
TicketYa has a setting per business, `prices_include_igv` (true by default), that nothing uses yet: if it is
false, **do not issue** until the owner decides how the register should charge IGV. Test that SUNAT's
tolerance accepts the derived values with real price combinations.

## 6. Open questions

**For the owner**

1. Approve Nubefact from S/ 70 a month (S/ 700 a year)?
2. Create the test account, so the five test documents can be made.
3. Do the register's prices always include IGV?
4. Does the customer send today with its own certificate or through another PSE?

**For the accountant**

1. What does the customer get when a branch has no internet (section 3)?
2. If a sale is made offline and issued the next day, which issue date goes on the document?
3. Must a boleta that was numbered but never sent be reported as "anulado"?
4. Is showing the document to the customer enough to rule out a void (R10)? And after 7 days, is "give it, then
   credit it" right?
5. 10th or 15th business day for a correcting credit note?
6. Do any sales carry detraction, retention or perception?

**For the provider**

1. After code 23, does the lookup let us tell our document from another with the same number? Can a stored document
   that did not reach SUNAT be corrected or withdrawn?
2. If SUNAT is down, do you queue and retry, and for how long?
3. Do boletas go one by one or in the daily summary, and who sends the summary?
4. What limits do you apply to voiding a boleta through the API, and can one that never reached SUNAT be reported as
   voided?
5. Is the PDF link enough for the one-year download rule (R22)?
6. Can you work while another system sends for the same RUC with its own certificate?
7. How long does the S/ 70 price last? Does it cover several branches? Price of a second RUC and of documents above 500? Do guides count towards the 500?

[nube-price]: https://www.nubefact.com/precios
[nube-int]: https://www.nubefact.com/integracion
[nube-home]: https://www.nubefact.com/facturacion-electronica-sunat-peru
[nube-alta]: https://www.nubefact.com/dar-de-alta-como-pse-proveedor-de-servicios-electronicos
[nube-man]: https://docs.google.com/document/d/1QWWSILBbjd4MDkJl7vCkL2RZvkPh0IC7Wa67BvoYIhA/edit
[nube-gre]: https://docs.google.com/document/d/1GCmIJNJVmuOD3LC0itdhdTu6260nJBIEmOwFdnIu5II/edit
[nube-codes]: https://www.nubefact.com/codigos-error-sunat/
[api-codes]: https://apisunat.net/errores-sunat
[kom-w]: https://kom.pe/facturacion-electronica-woocommerce-proveedores/
[facto-intro]: https://factolatam.com/en-pe/documentacion/api/ejemplos/intro-a-e-invoice/
[facto-price]: https://factolatam.com/en-pe/precios/
[facto-box]: https://factolatam.com/en-pe/documentacion/api/ejemplos/credenciales-sandbox/
[facto-good]: https://factolatam.com/en-pe/documentacion/api/ejemplos/buenas-practicas/
[facto-seq]: https://docs.koywe.com/api-reference/examples-peru/document-sequences
[facto-doc]: https://factolatam.com/en-pe/documentacion/api/ejemplos/crear-documentos/
[billme]: https://www.billmeperu.com/
[billme-idx]: https://quinodevelop.gitbook.io/billme/llms.txt
[billme-doc]: https://quinodevelop.gitbook.io/billme/uso-de-la-api/markdown/factura-boleta.md
[biz]: https://bizlinks.com.pe/wp-content/uploads/2024/04/Brochure-PSE-corta-V1-min.pdf
[rs3]: https://www.sunat.gob.pe/legislacion/superin/2023/000003-2023.pdf
[rs48]: https://www.sunat.gob.pe/legislacion/superin/2026/000048-2026.pdf
[an48]: https://www.sunat.gob.pe/legislacion/superin/2026/anexo-000048-2026.pdf
[rs143]: https://www.sunat.gob.pe/legislacion/superin/2026/000143-2026.pdf
[c27]: https://cpe.sunat.gob.pe/cambios-para-2027
[rs114]: https://www.sunat.gob.pe/legislacion/superin/2019/114-2019.pdf
[rs199]: https://www.sunat.gob.pe/legislacion/superin/2015/199-2015.pdf
[rs123]: https://www.sunat.gob.pe/legislacion/superin/2022/123-2022.pdf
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
