# Exchange rate

One buy and one sell rate per day, in soles per US dollar, shared by the whole company. Only
operations in dollars need it.

## Source

SUNAT's file for other systems, `https://www.sunat.gob.pe/a/txt/tipoCambio.txt`: one line with the
rate it publishes for the day (`16/03/2026|3.446|3.453|`). It sits behind `RateSource` in
`apps/erp-api/src/lib/rate-source.ts`.

| Source                      | Why, or why not                                                                                                                                                                                                         |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SUNAT's file** (chosen)   | Official, free, no account, and already dated by the day it is **published**, which is the one IGV uses. Only the current day.                                                                                          |
| [BCRP's API][bcrp]          | Official and documented, with past days. Dated by the day the market closed, so each date would have to be moved. A [third party][econ] says that its terms restrict commercial use; they could not be opened to check. |
| Private APIs (Decolecta...) | A copy of the same data, with an account and a quota.                                                                                                                                                                   |

The rule: IGV uses the average sell rate published on the day of the operation ([SUNAT report
118-2016][i118]), and the last one published when there is none that day ([article 5, 17][rule]).
Confirm with the accountant.

Its format was checked against the real file on 2026-12-30 (`30/12/2026|3.5|3.506|`), and it is the one
that [people who use it][gist] describe. **Not verified:** SUNAT publishes no terms for it that we found, and
it was not called from Cloudflare. Check the first run in staging. If it changes or blocks Cloudflare,
the run fails with a clear log and the rate is typed by hand.

## How it works

- A cron trigger runs at 7:00, 9:00 and 12:00 in Lima. It asks SUNAT first and touches the database
  only with an answer. Running again only follows a correction of SUNAT.
- **Typed by hand** when the source is late, in Configuración > Tipo de cambio: `PUT /api/v1/exchange-rates/:date`, by the owner or the
  accountant. It keeps who did it, and a later load never replaces it. Nor does it fill in
  a day whose rate someone deleted.
- **Weekends and holidays.** SUNAT's file seems to repeat the last rate on those days
  ([a site that copies it][leon] has every day), and then they have a row like any other.
- **A day without a rate** uses the last one, up to 7 days old, with a `notice` that says which day it
  is from. On a working day it means that ours did not load: show it, so someone types the right one.
- **Purchases and documents** call `rateForOperation`: null in soles, and a 409 with a clear message
  in dollars without a rate. They store the value in an `exchangeRateValue()` column, never a
  reference to the row, so a correction does not change history.

[bcrp]: https://estadisticas.bcrp.gob.pe/estadisticas/series/ayuda/api
[econ]: https://econdatalibrary.com/bcrp
[i118]: https://www.sunat.gob.pe/legislacion/oficios/2016/informe-oficios/i118-2016.pdf
[rule]: https://noticierocontable.com/tipo-de-cambio-sunat-o-sbs/
[leon]: https://www.leondelsur.pe/datos/tipo-de-cambio
[gist]: https://gist.github.com/juanpablocs/b64c5c6461324556023ccac9cba2977d
