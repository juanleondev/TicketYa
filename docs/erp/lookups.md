# RUC and DNI lookup

Typing a RUC or DNI fills in the name, address and tax status of a customer or supplier. The data
comes from an external service, behind `DocumentLookup` in
`apps/erp-api/src/lib/document-lookup.ts`. If it fails or there is none, the user types the data.

The registers of TicketYa use it too, only for the name: `POST /api/v1/pos/customer-name`, at most 20 a minute for each
register. A customer whose boleta or factura the ERP issues becomes one of its customers, so the next time costs nothing. One of a
sale note alone does not. Count it when choosing a plan.

Our own rows are checked first: an answer for someone already registered costs nothing. The full
SUNAT register (16 million RUC) is not copied: it does not fit in the database plan.

## Services compared (2026-12-30)

| Service                   | Price                                                                                                     | RUC answer                               | DNI answer | Notes                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------- | --------------------------------------------------------------------------------- |
| [Decolecta][dec]          | 1,000 requests a month free on its home page, 100 in its [quickstart][quick]. Paid plans: not public, ask | Name, status, condition, address, ubigeo | Names      | Documented answers and errors. The DNI or RUC travels in the URL of our request.  |
| [json.pe][json]           | 100 credits free, then S/ 15 a month + IGV for 20,000 (S/ 150 a year)                                     | Name, status, condition, address, ubigeo | Names      | Public prices. The number travels in the body.                                    |
| [ApiPeruDev][dev]         | Free plan; the prices of the others did not load                                                          | Name, status, condition and more         | Yes        | Could not be compared in full.                                                    |
| SUNAT and RENIEC directly | —                                                                                                         | Web page with a captcha                  | Agreement  | SUNAT has no public API for this. RENIEC needs an agreement and a dedicated line. |

**Proposal: Decolecta**, with json.pe as the replacement. A business only asks for customers it does
not have yet, so the free requests may be enough (confirm how many there are), and json.pe is cheap if they are not. Both are private
companies that resell public data: neither promises to stay up, which is why the lookup is optional.

Not verified: the terms of each service, and the adapter against the real service, because nobody
has an account yet. It follows the [documented answers][doc] and is tested with them.

## Turn it on

1. The owner creates the account and accepts its terms.
2. `npx wrangler secret put ERP_LOOKUP_TOKEN --env staging` (and `production`), in `apps/erp-api`.

In development there is no token and a fake answers: numbers whose last digits are `404` do not
exist and `500` fails (in a RUC, the last three before the check digit).

## Personal data

Names, documents and addresses stay out of the logs. Cloudflare logs the URL of each request, so
searches and lookups send them in the body of a `POST`. When the service fails, only the status is
logged.

[quick]: https://decolecta.gitbook.io/docs/getting-started/quickstart.md
[dec]: https://decolecta.com/
[doc]: https://decolecta.gitbook.io/docs/servicios/integrations
[json]: https://json.pe/api-consulta
[dev]: https://apiperu.dev/
