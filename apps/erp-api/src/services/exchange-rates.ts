import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { decimal } from "@ticketya/erp-db/decimal";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, desc, eq, gte, isNull, lte } from "drizzle-orm";
import { recordAudit } from "../lib/audit";
import { fail, postgresError } from "../lib/errors";
import type { PublishedRate, RateSource } from "../lib/rate-source";
import { inTransaction } from "../lib/transaction";
import type { Write } from "../lib/write";
import type {
  ExchangeRate,
  ListExchangeRatesQuery,
  ListExchangeRatesResponse,
  RateForDateResponse,
  SaveExchangeRateRequest,
} from "../schemas/exchange-rates";

const { company, exchangeRate } = schema;
type RateRow = typeof exchangeRate.$inferSelect;

/**
 * How old the last rate may be when a day has none: enough for the longest breaks (Holy Week, long
 * weekends). SUNAT's file seems to have every day, so usually it means that ours did not load.
 */
const MAX_AGE_DAYS = 7;

const toRate = ({ date, buy, sell, source, enteredBy }: RateRow): ExchangeRate => ({
  date,
  buy,
  sell,
  source,
  enteredBy,
});

/** `2026-12-27` -> `27/12/2026`. */
const display = (date: string) => date.split("-").reverse().join("/");
const daysBefore = (date: string, days: number) =>
  new Date(Date.parse(date) - days * 86_400_000).toISOString().slice(0, 10);

const live = (tenantId: string) => and(eq(exchangeRate.tenantId, tenantId), isNull(exchangeRate.deletedAt));

async function findRate(
  db: Pick<Database, "select">,
  tenantId: string,
  date: string,
): Promise<RateForDateResponse | null> {
  // Tomorrow's rate does not exist yet: the last one is not it.
  if (isFuture(date)) return null;
  const [row] = await db
    .select()
    .from(exchangeRate)
    .where(and(live(tenantId), lte(exchangeRate.date, date), gte(exchangeRate.date, daysBefore(date, MAX_AGE_DAYS))))
    .orderBy(desc(exchangeRate.date))
    .limit(1);
  if (!row) return null;
  const notice =
    row.date === date
      ? null
      : `No tenemos el tipo de cambio del ${display(date)}. Se usa el último, del ${display(row.date)}.`;
  return { rate: toRate(row), notice };
}

const isFuture = (date: string) => date > toLimaDateString(new Date());
const missing = (date: string) =>
  isFuture(date)
    ? `El ${display(date)} es una fecha futura: todavía no tiene tipo de cambio.`
    : `Falta el tipo de cambio del ${display(date)}. El dueño o el contador debe registrarlo.`;

export async function getRate(db: Database, tenantId: string, date: string): Promise<RateForDateResponse> {
  return (await findRate(db, tenantId, date)) ?? fail(404, missing(date));
}

/**
 * For purchases and documents: the rate of an operation in dollars, or a 409 that says what is
 * missing. Null in soles, which need none. Store the value with the operation, in an
 * `exchangeRateValue()` column, and show `notice` to the user.
 */
export async function rateForOperation(
  tx: Pick<Database, "select">,
  tenantId: string,
  { currency, date }: { currency: "PEN" | "USD"; date: string },
): Promise<RateForDateResponse | null> {
  if (currency === "PEN") return null;
  return (await findRate(tx, tenantId, date)) ?? fail(409, missing(date));
}

export async function listRates(
  db: Database,
  tenantId: string,
  { from, to, page, pageSize }: ListExchangeRatesQuery,
): Promise<ListExchangeRatesResponse> {
  const where = and(
    live(tenantId),
    from ? gte(exchangeRate.date, from) : undefined,
    to ? lte(exchangeRate.date, to) : undefined,
  );
  const [total, rows] = await Promise.all([
    db.$count(exchangeRate, where),
    db
      .select()
      .from(exchangeRate)
      .where(where)
      .orderBy(desc(exchangeRate.date))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { page, pageSize, total, rates: rows.map(toRate) };
}

async function lockRate({ tx, tenantId }: Write, date: string): Promise<RateRow | undefined> {
  const [row] = await tx
    .select()
    .from(exchangeRate)
    .where(and(live(tenantId), eq(exchangeRate.date, date)))
    .for("no key update");
  return row;
}

type Values = Pick<RateRow, "buy" | "sell">;
const same = (a: Values, b: Values) => decimal(a.buy).eq(decimal(b.buy)) && decimal(a.sell).eq(decimal(b.sell));

/**
 * Types or corrects the rate of a day. It wins over the loaded one, and the audit log keeps both.
 * With the numbers it already has, it stays as it was: one of SUNAT goes on following its corrections.
 */
export async function saveRate(
  w: Write,
  date: string,
  { replaces, ...input }: SaveExchangeRateRequest,
): Promise<ExchangeRate> {
  if (isFuture(date)) fail(400, "No puedes registrar el tipo de cambio de un día futuro.");
  const { tx, tenantId, userId, audit } = w;
  const values = { ...input, source: "manual" as const, enteredBy: userId };
  const [created] = await tx
    .insert(exchangeRate)
    .values({ ...values, tenantId, date })
    .onConflictDoNothing()
    .returning();
  if (created) {
    if (replaces) fail(409, `Alguien eliminó el tipo de cambio del ${display(date)}. Revisa y guarda otra vez.`);
    await audit({ action: "exchange_rate.created", entity: "exchange_rate", entityId: created.id, after: created });
    return toRate(created);
  }
  const before = await lockRate(w, date);
  // Someone deleted it between both queries.
  if (!before) fail(409, "Otra persona cambió este tipo de cambio. Inténtalo de nuevo.");
  if (same(before, input)) {
    await audit({
      action: "exchange_rate.updated",
      entity: "exchange_rate",
      entityId: before.id,
      before,
      after: before,
    });
    return toRate(before);
  }
  if (replaces !== undefined && !(replaces && same(before, replaces))) {
    fail(
      409,
      `El ${display(date)} ya tiene otro tipo de cambio: compra ${before.buy}, venta ${before.sell}. Revisa y guarda otra vez.`,
    );
  }
  const [after] = await tx.update(exchangeRate).set(values).where(eq(exchangeRate.id, before.id)).returning();
  if (!after) throw new Error("The exchange rate was not updated");
  await audit({ action: "exchange_rate.updated", entity: "exchange_rate", entityId: after.id, before, after });
  return toRate(after);
}

export async function deleteRate(w: Write, date: string): Promise<void> {
  const before = await lockRate(w, date);
  if (!before) fail(404, `No hay tipo de cambio del ${display(date)}.`);
  const [after] = await w.tx
    .update(exchangeRate)
    .set({ deletedAt: new Date(), deletedBy: w.userId })
    .where(eq(exchangeRate.id, before.id))
    .returning();
  await w.audit({ action: "exchange_rate.deleted", entity: "exchange_rate", entityId: before.id, before, after });
}

/** The published rate for one business, unless a person already decided about that day. */
async function loadTenantRate(tx: Transaction, tenantId: string, published: PublishedRate): Promise<void> {
  const ofDay = and(eq(exchangeRate.tenantId, tenantId), eq(exchangeRate.date, published.date));
  const audit = (action: string, after: RateRow, before?: RateRow) =>
    recordAudit(tx, { tenantId, userId: null }, { action, entity: "exchange_rate", entityId: after.id, before, after });

  const rows = await tx.select().from(exchangeRate).where(ofDay).for("no key update");
  const current = rows.find((row) => !row.deletedAt);
  if (current) {
    // Typed by someone, or nothing new.
    if (current.source === "manual" || same(current, published)) return;
    const [after] = await tx.update(exchangeRate).set(published).where(eq(exchangeRate.id, current.id)).returning();
    if (after) await audit("exchange_rate.reloaded", after, current);
    return;
  }
  // Someone deleted the rate of this day: do not bring it back.
  if (rows.length > 0) return;
  const [created] = await tx
    .insert(exchangeRate)
    .values({ ...published, tenantId, source: "sunat" })
    .onConflictDoNothing()
    .returning();
  if (created) await audit("exchange_rate.loaded", created);
}

/**
 * Saves the published rate for every business. It can run again: it follows the source's own
 * corrections, but never what someone typed or deleted.
 */
export async function loadExchangeRate(db: Database, source: RateSource): Promise<void> {
  // Before touching the database, so a failure does not wake Neon.
  const published = await source();
  const tenants = await db
    .select({ tenantId: company.tenantId })
    .from(company)
    .where(isNull(company.deletedAt))
    .orderBy(asc(company.tenantId));
  let failures = 0;
  for (const { tenantId } of tenants) {
    try {
      await inTransaction(db, (tx) => loadTenantRate(tx, tenantId, published));
    } catch (error) {
      failures++;
      const postgres = postgresError(error);
      const reason = postgres
        ? `Postgres ${postgres.code} ${postgres.constraint ?? ""}`
        : ((error as Error).cause ?? error);
      console.error(`Exchange rate not saved for tenant ${tenantId}: ${reason}`);
    }
  }
  // Marks the run as failed; the other businesses already have their rate.
  if (failures > 0) throw new Error(`The exchange rate failed for ${failures} of ${tenants.length} tenants`);
}
