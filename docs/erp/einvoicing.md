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

**Recommendation: Nubefact, "Integración vía TXT-JSON" plan, S/ 70 a month with IGV.** It is
the only one of the four where we could confirm a public price, an included certificate and
sender guides in the same plan. Our volume (about 170 documents and 12 guides, 182 a month) is well under its
500 documents.

Two things must be true in the test account before D3 depends on it: asking for a
document by series and number works after a timeout, and sending the same number twice does
not issue it twice. If either fails, use FACTO.

|                               | Nubefact                                                                                                                 | FACTO (Koywe)                                                                                                                                    | Billme                                                                               | Bizlinks                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Role before SUNAT             | PSE and OSE [third party][kom-w]                                                                                         | Reseller: the company authorizes **Efact** as its PSE [provider][facto-intro]                                                                    | **Neither PSE nor OSE**: sends with your certificate and SOL user [provider][billme] | PSE [provider][biz]                                |
| Documents                     | Facturas, boletas, notes, sender guides [provider][nube-price]. Voids: a client library has them [third party][nube-lib] | Facturas, boletas, notes, voids, guides [provider][facto-intro]                                                                                  | Facturas, boletas, notes, voids, guides [provider][billme]                           | Facturas and others; guides are a separate product |
| Price                         | **S/ 70 a month or S/ 700 a year, IGV included**, up to 500 documents [provider][nube-price]                             | Micro plan S/ 104 + API S/ 52 a month, **+ IGV** (about S/ 184). Limited by **amount sold**: API up to S/ 25,000 a month [provider][facto-price] | S/ 25, 60 or 130 a month, unlimited documents. IGV not stated [provider][billme]     | Not public                                         |
| Certificate                   | Included [provider][nube-price]                                                                                          | [unconfirmed]                                                                                                                                    | You bring it [provider][billme]                                                      | [unconfirmed]                                      |
| Test environment              | Free sign-up gives a URL and token [provider][nube-int]                                                                  | Public sandbox [provider][facto-box]                                                                                                             | Free test keys [provider][billme]                                                    | [unconfirmed]                                      |
| Keeps the files               | 5 years [provider][nube-home]                                                                                            | [unconfirmed]                                                                                                                                    | Emission log 40, 60 or 90 days [provider][billme]                                    | 5 years [provider][biz]                            |
| Repeats, timeouts, SUNAT down | Not documented where we could read it                                                                                    | Reports SUNAT's 1033 "already registered"; timeouts not covered [provider][facto-err]                                                            | Not documented; has "get CDR" and ticket status [provider][billme-idx]               | Not documented                                     |
| Minimum term                  | Monthly or yearly; none stated. Refund within 7 days [provider][nube-price]                                              | Monthly or yearly; none stated                                                                                                                   | Monthly; none stated                                                                 | Not public                                         |
| Extra companies (RUC)         | Not stated; ask                                                                                                          | Not stated; ask                                                                                                                                  | By plan: 1, 3 or 6 production keys                                                   | Not public                                         |

Why not the others:

- **FACTO**: the limit is on the amount sold, so a good month costs more. Its documentation is
  the best, which makes it the fallback.
- **Billme**: cheapest, but we would hold the certificate and give a third party a SOL user.
  Nobody is accountable to SUNAT as a registered provider.
- **Bizlinks**: aimed at larger companies, no public price.

The S/ 70 in the task is **confirmed** on Nubefact's own page. The cost of a document above 500
is not published.

**Not read:** Nubefact's field manuals ([documents][nube-man], [guides][nube-gre]) are Google Docs
that need a browser, so its field names, error codes and duplicate behaviour are not in this
document. The guide manual's summary does say that a new guide must be accepted by SUNAT first, and
that you call `consultar_guia` after `generar_guia` to get the PDF and CDR. Nubefact labels the
guide manual "beta". D3 starts by reading both.

### Registering it with Lions' RUC

1. The owner enters SUNAT Operaciones en Línea with the SOL key, goes to "Comunicación de
   tercerización con PSE", "Altas / Bajas de PSE", and adds NUBEFACT S.A., RUC 20600695771.
   Then emails Nubefact. [provider][nube-alta]
2. The link works from the next calendar day. [official][see]

Can it coexist with SIEPERU?

- A company may have **one or more PSEs** at once. [official][rs199]
- Using a PSE while SIEPERU sends directly with Lions' own certificate is **[unconfirmed]**: the
  rule presents both as options and does not say whether they combine. Ask Nubefact.
- In any case **each system needs its own series**, so they can never issue the same number.
- After removing a PSE it may keep working until the 7th calendar day of the next month.
  [official][rs199]

## 2. Rules the code must enforce

"Day" is a calendar day in Lima. A deadline of N days counts from the day after the issue date:
a factura of the 10th can be sent until the 13th.

### Sending

| #   | Rule                                                                                                                                                                                                                                     | Source                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| R1  | A factura and its notes are sent on the issue date or within **3 days**. After that, what is sent **is not a factura**, even if the customer already has it.                                                                             | [official] [RS 000003-2023][rs3]; kept in [RS 000048-2026][rs48], 2026-03-26             |
| R2  | A boleta and its notes are sent one by one within **5 days**, or in a daily summary within **7 days**. After day 5 only the summary is left.                                                                                             | [official] [RS 114-2019][rs114], [SUNAT, OSE page][ose]                                  |
| R3  | A **rejected** factura or note is not valid and its **number is used up**. Issue a new one with a new number.                                                                                                                            | [official] [Programmer's manual][man], [FAQ][faq], [OSE page][ose]                       |
| R4  | An **exception** (codes 0100-1999) means the document was **not reported**. Fix it and send it again with the same number. **Except 1032 and 1033**: SUNAT already has that number, voided or rejected (1032) or with other data (1033). | [official] [Programmer's manual][man]; 1032 and 1033 as listed by [Nubefact][nube-codes] |
| R5  | Codes 4000 and above are observations: the document **is accepted**. Keep and show them.                                                                                                                                                 | [official] [Programmer's manual][man]                                                    |
| R6  | Series have 4 characters: facturas start with F, boletas with B (SUNAT's portal uses E). Numbers have up to 8 digits and start at 1.                                                                                                     | [official] [FAQ][faq] (old, undated)                                                     |

### Contents

| #   | Rule                                                                                                                                                                                                  | Source                                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R7  | A factura needs the customer's RUC.                                                                                                                                                                   | [official] [RCP art. 8, 1.8][rcp3]                                                                                                                                        |
| R8  | A boleta **above S/ 700** needs the customer's full name and the type and number of their ID. The same applies if the customer asks for it. Exactly S/ 700.00 does not.                               | [official] [RCP art. 8, 3.10][rcp3] (RS 303-2018, in force since 2019-01-01)                                                                                              |
| R9  | From **2027-01-01**, a product code that is not 8 digits of Catalog 25 gets the document **rejected** (3496). A **missing** code does not. Send a code only when it is valid; otherwise leave it out. | Invalid code: [third party] [KOM][kom-code], [JDM][jdm], both citing SUNAT's [validation file][val], which we could not open. Not a minimum requirement: [official][code] |

### Credit notes and voids

| #   | Rule                                                                                                                                                                                      | Source                                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| R10 | A void (baja) is only for a document that was accepted and **never given to the customer**. If the customer has it, the only way is a credit note.                                        | [official] [FAQ][faq], [Operations page][oper], [OSE page][ose]                              |
| R11 | From **2027-01-01** the void is sent within **7 days of the document's date**. Until then the 7 days count from SUNAT's acceptance. **Enforce the new, stricter rule from the start.**    | [official] [SUNAT, changes for 2027][c27], updated 2026-12-14; [RS 000048-2026][rs48]        |
| R12 | A factura is voided with a "comunicación de baja". A boleta is voided by sending it as "anulado" in the daily summary of its issue date. One notice only holds documents of the same day. | [official] [RS 114-2019][rs114], [OSE page][ose]                                             |
| R13 | From **2027-01-01** a credit or debit note changes **only one** document.                                                                                                                 | [official] [SUNAT, changes for 2027][c27]; [annex of RS 000048-2026][an48], annexes V and VI |
| R14 | A credit note for a factura needs that factura **accepted** by SUNAT.                                                                                                                     | [official] [Issuer system page][see]                                                         |
| R15 | A credit note goes to the same customer as the original.                                                                                                                                  | [official] [RCP art. 10, 1.3][rcp3]                                                          |
| R16 | A discount given **after** the sale cannot be done with a credit note on a final consumer's boleta. Returns and cancellations can.                                                        | [official] [RCP art. 10, 1.1 and 1.4][rcp3]                                                  |

A credit note that corrects the customer or the description has its own deadline: SUNAT's page says
the 10th business day of the next month in one section and the 15th in another
([credit notes][nc]). Use the 10th until the accountant confirms.

### Despatch guides

| #   | Rule                                                                                                                                                                                           | Source                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| R17 | The sender's guide is issued **before** the goods leave.                                                                                                                                       | [official] [Guide page][gre]                                                             |
| R18 | Moving goods between two branches needs a guide (reason 04, "Traslado entre establecimientos de la misma empresa"). Within one address it does not.                                            | [official] [RCP art. 18-19][rcp5], [annex of RS 000240-2024][an240], [Guide FAQ][grefaq] |
| R19 | A guide can only be voided before the move starts, or if the recipient changes before arrival. Never once a "guía por evento" exists. The void is done **in SUNAT's portal with the SOL key**. | [official] [RS 000123-2022][rs123], [Guide FAQ][grefaq]                                  |
| R20 | Private transport needs the plate, and the driver's ID, name and licence. Public transport needs the carrier's RUC. One guide per recipient, arrival point and vehicle.                        | [official] [RS 000123-2022][rs123], [Guide page][gre]                                    |

### Keeping files

| #   | Rule                                                                                                                                                                           | Source                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| R21 | The company must keep its documents, CDRs, summaries and voids. The PSE does not take over that responsibility. We store XML, CDR and PDF in our own R2 as soon as they exist. | [official] [RS 199-2015, art. 3][rs199], [Operations page][oper] |
| R22 | The customer must be able to download the document from a web page, behind some identification, for **at least one year**.                                                     | [official] [Operations page][oper], [Boleta page][bol]           |

### The 2027 changes, settled

[RS 000048-2026][rs48] was going to apply from 2026-08-01. [RS 000143-2026][rs143] (2026-07-29) moved it
to **2027-01-01**, and some parts to 2027-04-01 that do not affect Lions (new kinds of issuers). Why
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
  gets a second document.

## 4. Provider-neutral interface (D3, D4, D6)

One interface in `apps/erp-api`. Nothing outside the adapter knows the provider's field names, codes
or URLs. Development and tests use a fake adapter that can produce every outcome below.

```ts
type DocumentRef = {
  issuerRuc: string;
  type: "factura" | "boleta" | "credit_note" | "debit_note" | "despatch_guide";
  series: string;
  number: number;
};

type SendOutcome =
  | { kind: "accepted"; observations: Issue[]; files: FileRef[] }
  | { kind: "processing"; ticket?: string } // received, SUNAT has not answered
  | { kind: "rejected"; issues: Issue[] } // SUNAT said no: final (R3)
  | { kind: "not_reported"; retryable: boolean; issues: Issue[] } // SUNAT does not have it (R4)
  | { kind: "unknown"; reason: string }; // timeout, cut connection, unreadable answer

type StatusOutcome = SendOutcome | { kind: "not_found" } | { kind: "voided" };

interface EInvoicingProvider {
  issue(document: IssueRequest): Promise<SendOutcome>;
  getStatus(ref: DocumentRef): Promise<StatusOutcome>;
  void(ref: DocumentRef, reason: string): Promise<SendOutcome>; // accepted = voided
  getVoidStatus(ref: DocumentRef): Promise<StatusOutcome>;
  getFile(ref: DocumentRef, file: "xml" | "cdr" | "pdf"): Promise<ReadableStream | null>;
}
```

`DocumentRef` is the identity everywhere. It works as the idempotency key because a number is never
reused. Guides have no `void`: the adapter returns `not_reported` with `retryable: false` and the screen
explains the portal steps (R19).

### States of a document

```
pending ──► sending ──► accepted ──► voiding ──► voided
   ▲           │                        └─ rejected or late ─► accepted
   │           ├──► processing ──► accepted | rejected
   │           ├──► unknown ──(getStatus)──► any of these
   │           ├──► rejected        final: new document, new number
   └───────────┴─ not_reported      same number again

pending | unknown ──► expired       deadline passed and SUNAT does not have it: final
```

- `accepted` means **SUNAT** accepted it. "The provider received it" is `processing`.
- `rejected` and `expired` keep their number forever. Replacing them creates a **new document linked to the
  old one** and must **not move stock again**: the goods left once.
- `expired` is set only after `getStatus` confirms that SUNAT does not have it.
- A guide lets the goods leave only when it is `accepted`.
- `voided` reverses stock and balances with new records, and only once the void is accepted.

### Sending, errors and timeouts

1. Take the number and save the document as `pending` in one transaction. Never call the provider inside it.
2. Mark it `sending` with a lease, so that only one worker sends it. Save the attempt **before** the
   call: a crash then shows as an attempt without a result. As attempts cannot be updated, the
   result is a second row.
3. Save the exact payload. A resend uses the **same payload and number**, never one rebuilt from
   current data.
4. Call with a time limit (start with 30 seconds). Then act:

| Result                                                                | Do                                                                    |
| --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Accepted                                                              | Store the files in R2. If a download fails, retry only the download.  |
| Rejected by SUNAT                                                     | Stop. Alert. A person fixes the data and issues a new document.       |
| Timeout, cut connection, 5xx or unreadable answer                     | `unknown`. **Ask before resending.**                                  |
| Provider says invalid data                                            | `not_reported`, not retryable. Alert.                                 |
| 401, 403 or unpaid account                                            | Pause **all** sending for the tenant and alert. Do not burn attempts. |
| 429, or SUNAT unavailable (0100-0999)                                 | `not_reported`, retryable.                                            |
| "Already registered" (SUNAT 1032 or 1033, or the provider's own code) | **Not a failure.** Treat as `unknown`.                                |

**Before any resend**, call `getStatus`:

- Accepted, processing, rejected or voided: take that state. Do not send.
- Accepted, but with another total, customer or XML hash: **stop and alert**. Two documents claimed one number.
- `not_found`: wait at least 5 minutes from the last attempt, because it may still be on its way, ask
  again, and only then resend.
- `getStatus` fails too: stay `unknown`. **Never take a new number to get out of `unknown`**: that is how
  a sale ends up with two facturas.

Retries: after 1, 5, 15 and 60 minutes, then hourly in opening hours (Neon must be allowed to
suspend). Alert (D5) after the first failed hour and again when one day is left. The wait times and the
30 seconds are our proposal, not a provider's requirement.

A void follows the same steps with `getVoidStatus`. SUNAT answers voids and summaries with a ticket
([official][man]), so expect `processing` first.

### Void or credit note? (D4, E6)

```
Has SUNAT accepted it?
├─ No, it is rejected or expired ─► nothing to cancel; replace it if the sale stands
├─ No, it is still on its way ────► wait. Do not void or credit something unresolved
└─ Yes
   ├─ Given to the customer? ─ yes ─► credit note (R10)
   └─ no
      ├─ within 7 days of its date ─► void (R11, R12)
      └─ later ─────────────────────► credit note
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
| **Credit note**     | Everything above, plus **one** affected document (type, series, number), reason code and reason text. Lines and amounts only for what is credited.                                                                                                                                                                                                                                                                                        |
| **Void**            | Document reference, its issue date, reason text.                                                                                                                                                                                                                                                                                                                                                                                          |
| **Sender's guide**  | Recipient. Reason (Catalog 20: 01 sale, 04 between branches). Start date. Gross weight and unit (KGM or TNE). Origin and arrival: 6-digit ubigeo, address, establishment code when it is ours. Transport: public (carrier's RUC and name, date handed over) or private (plate, driver's ID, name, licence); category M1 or L vehicle flag. Lines: code, description, unit, quantity. Related documents.                                   |

Sources: guide fields, [annex of RS 000108-2026][an108] (in force since 2026-06-01) and [RS 000123-2022][rs123].
Document fields, [Billme][billme-doc] and [FACTO][facto-doc] manuals, as a cross-check of what two APIs ask for.

**[unconfirmed]**, to check in the test account:

- Credit note reason codes (Catalog 09), usually 01 cancellation, 06 full return, 07 return by line.
- Credit note series: usually starts with F or B like the document it changes.
- For reason 04, that the recipient is the company itself and both establishment codes are mandatory.
- Whether a rejected guide may reuse its number. The [programmer's manual][man] says yes, but it may describe the
  platform before 2022. Until tested, use a new number.

Rounding: amounts of a register sale come from TicketYa in céntimos and are not recomputed. Prices there
include IGV, so the value without IGV is derived. Test that SUNAT's tolerance accepts it with
real price combinations.

## 6. Open questions

**For the owner**

1. Approve Nubefact at S/ 70 a month (S/ 700 a year)?
2. Create the test account, so the five test documents can be made.
3. Does Lions send today with its own certificate or through another PSE?

**For the accountant**

1. What does the customer get when a branch has no internet (section 3)?
2. If a sale is made offline and issued the next day, which issue date goes on the document?
3. Is showing the document to the customer enough to rule out a void (R10)?
4. 10th or 15th business day for a correcting credit note?
5. Do any sales carry detraction, retention or perception?

**For the provider**

1. What do you answer to a number sent twice, with the same and with different data?
2. If SUNAT is down, do you queue and retry, and for how long?
3. Do boletas go one by one or in the daily summary, and who sends the summary?
4. Can a boleta be voided through the API, and what limits do you apply?
5. Is the PDF link enough for the one-year download rule (R22)?
6. Can you work while another system sends for the same RUC with its own certificate?
7. Price of a second RUC and of documents above 500? Do guides count towards the 500?

[nube-price]: https://www.nubefact.com/precios
[nube-int]: https://www.nubefact.com/integracion
[nube-home]: https://www.nubefact.com/facturacion-electronica-sunat-peru
[nube-alta]: https://www.nubefact.com/dar-de-alta-como-pse-proveedor-de-servicios-electronicos
[nube-man]: https://docs.google.com/document/d/1QWWSILBbjd4MDkJl7vCkL2RZvkPh0IC7Wa67BvoYIhA/edit
[nube-gre]: https://docs.google.com/document/d/1GCmIJNJVmuOD3LC0itdhdTu6260nJBIEmOwFdnIu5II/edit
[nube-codes]: https://www.nubefact.com/codigos-error-sunat/
[nube-lib]: https://nuget.org/packages/NubeFactDotNet
[kom-w]: https://kom.pe/facturacion-electronica-woocommerce-proveedores/
[facto-intro]: https://factolatam.com/en-pe/documentacion/api/ejemplos/intro-a-e-invoice/
[facto-price]: https://factolatam.com/en-pe/precios/
[facto-box]: https://factolatam.com/en-pe/documentacion/api/ejemplos/credenciales-sandbox/
[facto-err]: https://factolatam.com/en-pe/documentacion/api/ejemplos/errores-comunes/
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
[nc]: https://cpe.sunat.gob.pe/tipos_de_comprobantes/nota_de_credito
[gre]: https://cpe.sunat.gob.pe/tipos_de_comprobantes/guiaderemision
[grefaq]: https://cpe.sunat.gob.pe/node/122
[cont]: https://cpe.sunat.gob.pe/informacion_general/procedimiento_contingencia
[code]: https://cpe.sunat.gob.pe/informacion_general/codigoproducto
[val]: https://cpe.sunat.gob.pe/guias-y-manuales
[faq]: http://contenido.app.sunat.gob.pe/insc/ComprobantesDePago+Electronicos/FAQ_desde_sistemas_contrib.pdf
[man]: https://cpe.sunat.gob.pe/sites/default/files/inline-files/manual_programador%20(1).pdf
[kom-code]: https://kom.pe/codigo-de-producto-sunat-2027-que-cambia-en-tus-facturas-y-boletas/
[jdm]: https://jdm.com.pe/blog/codigo-producto-sunat-2027/
