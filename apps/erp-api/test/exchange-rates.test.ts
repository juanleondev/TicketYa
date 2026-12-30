import { schema } from "@ticketya/erp-db";
import { createTestDatabase, type TestDatabase } from "@ticketya/erp-db/testing";
import { toLimaDateString } from "@ticketya/shared";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { systemBranches } from "../src/lib/branch-access";
import { openDb } from "../src/lib/db";
import { createRateSource, fakeRateSource, parseSunatRate, sunatRateSource } from "../src/lib/rate-source";
import { inTransaction } from "../src/lib/transaction";
import { deleteRate, loadExchangeRate, rateForOperation, saveRate } from "../src/services/exchange-rates";
import { createTenant, env } from "./helpers";

const { auditLog, company, exchangeRate } = schema;

// Its own database: loading writes to every tenant, and other tests count their rows.
let database: TestDatabase;
let connection: ReturnType<typeof openDb>;
let bindings: typeof env;
beforeAll(async () => {
  database = await createTestDatabase();
  bindings = { ...env, ERP_DB: { connectionString: database.url } };
  connection = openDb(bindings);
});
afterAll(async () => {
  await connection.close();
  await database.drop();
});

const ratesOf = (tenantId: string) =>
  connection.db.select().from(exchangeRate).where(eq(exchangeRate.tenantId, tenantId)).orderBy(exchangeRate.date);
const published =
  (date: string, sell = "3.453") =>
  async () => ({ date, buy: "3.446", sell });
const type = (tenantId: string, date: string, sell: string) =>
  inTransaction(connection.db, (tx) =>
    saveRate({ tx, tenantId, userId: "ana", branches: systemBranches(), audit: async () => {} }, date, {
      buy: "3.4",
      sell,
    }),
  );

describe("loading the rate", () => {
  it("runs on schedule for every business, once", async () => {
    const [a, b] = [await createTenant(connection.db), await createTenant(connection.db)];
    const run = () => worker.scheduled({ scheduledTime: Date.now() } as ScheduledController, bindings);
    await Promise.all([run(), run()]);
    await run();
    for (const { tenantId } of [a, b]) {
      const today = toLimaDateString(new Date());
      expect(await ratesOf(tenantId)).toMatchObject([
        { date: today, buy: "3.500", sell: "3.510", source: "sunat", enteredBy: null },
      ]);
      const entries = await connection.db.select().from(auditLog).where(eq(auditLog.tenantId, tenantId));
      expect(entries).toMatchObject([{ userId: null, action: "exchange_rate.loaded" }]);
    }
  });

  it("keeps what someone typed, and skips deleted businesses", async () => {
    const { tenantId } = await createTenant(connection.db);
    const closed = await createTenant(connection.db);
    await connection.db.update(company).set({ deletedAt: new Date() }).where(eq(company.id, closed.company.id));
    await type(tenantId, "2026-03-14", "3.999");
    await loadExchangeRate(connection.db, published("2026-03-14"));
    expect(await ratesOf(tenantId)).toMatchObject([{ sell: "3.999", source: "manual", enteredBy: "ana" }]);
    expect(await ratesOf(closed.tenantId)).toEqual([]);
  });

  it("follows a correction of the source, and leaves a trace", async () => {
    const { tenantId } = await createTenant(connection.db);
    await loadExchangeRate(connection.db, published("2026-03-18", "3.498"));
    await loadExchangeRate(connection.db, published("2026-03-18", "3.504"));
    expect(await ratesOf(tenantId)).toMatchObject([{ sell: "3.504", source: "sunat" }]);
    const entries = await connection.db.select().from(auditLog).where(eq(auditLog.tenantId, tenantId));
    expect(entries.at(-1)).toMatchObject({ action: "exchange_rate.reloaded", before: { sell: "3.498" } });
  });

  it("stays SUNAT's when someone types the same numbers", async () => {
    const { tenantId } = await createTenant(connection.db);
    const load = (sell: string) =>
      loadExchangeRate(connection.db, async () => ({ date: "2026-03-20", buy: "3.4", sell }));
    await load("3.453");
    await type(tenantId, "2026-03-20", "3.453");
    await load("3.460");
    expect(await ratesOf(tenantId)).toMatchObject([{ sell: "3.460", source: "sunat", enteredBy: null }]);
  });

  it("does not bring back a rate that someone deleted, even if it was corrected before", async () => {
    const { tenantId } = await createTenant(connection.db);
    const load = () => loadExchangeRate(connection.db, published("2026-03-19"));
    const remove = () =>
      inTransaction(connection.db, (tx) =>
        deleteRate({ tx, tenantId, userId: "ana", branches: systemBranches(), audit: async () => {} }, "2026-03-19"),
      );
    const live = async () => (await ratesOf(tenantId)).filter((row) => !row.deletedAt);
    await load();
    await type(tenantId, "2026-03-19", "3.500");
    await remove();
    await load();
    expect(await live()).toEqual([]);
    await type(tenantId, "2026-03-19", "3.600");
    await load();
    expect(await live()).toMatchObject([{ sell: "3.600", source: "manual" }]);
  });

  it("goes on with the others when one fails, and reports it", async () => {
    const broken = await createTenant(connection.db);
    const { tenantId } = await createTenant(connection.db);
    await connection.db.execute(
      sql.raw(`alter table exchange_rate add constraint test_broken check (tenant_id <> '${broken.tenantId}')`),
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(loadExchangeRate(connection.db, published("2026-04-01"))).rejects.toThrow("failed for 1 of");
    expect(log.mock.calls.join()).toContain(`${broken.tenantId}: Postgres 23514 test_broken`);
    log.mockRestore();
    await connection.db.execute(sql`alter table exchange_rate drop constraint test_broken`);
    expect(await ratesOf(tenantId)).toHaveLength(1);
    // The next run completes it.
    await loadExchangeRate(connection.db, published("2026-04-01"));
    expect(await ratesOf(broken.tenantId)).toHaveLength(1);
  });

  it("writes nothing when the source fails", async () => {
    const { tenantId } = await createTenant(connection.db);
    await expect(loadExchangeRate(connection.db, () => Promise.reject(new Error("down")))).rejects.toThrow("down");
    expect(await ratesOf(tenantId)).toEqual([]);
  });
});

describe("the rate of an operation", () => {
  it("is not needed in soles, and stops one in dollars when it is missing", async () => {
    const { tenantId } = await createTenant(connection.db);
    const rate = (currency: "PEN" | "USD") =>
      rateForOperation(connection.db, tenantId, { currency, date: "2026-03-16" });
    expect(await rate("PEN")).toBeNull();
    await expect(rate("USD")).rejects.toMatchObject({
      status: 409,
      message: "Falta el tipo de cambio del 16/03/2026. El dueño o el contador debe registrarlo.",
    });
    await type(tenantId, "2026-03-14", "3.453");
    expect(await rate("USD")).toMatchObject({ rate: { sell: "3.453" }, notice: expect.stringContaining("14/03/2026") });
  });

  it("stays as it was when the rate is corrected later", async () => {
    const { tenantId } = await createTenant(connection.db);
    await type(tenantId, "2026-03-14", "3.453");
    const used = await rateForOperation(connection.db, tenantId, { currency: "USD", date: "2026-03-14" });
    await type(tenantId, "2026-03-14", "3.600");
    expect(used?.rate.sell).toBe("3.453");
    // Nothing can point to the rate instead of copying it: a correction would change history.
    const { rows } = await connection.db.execute(
      sql`select conname from pg_constraint where contype = 'f' and confrelid = 'exchange_rate'::regclass`,
    );
    expect(rows).toEqual([]);
    const where = and(eq(exchangeRate.tenantId, tenantId), eq(exchangeRate.date, "2026-03-14"));
    expect(await connection.db.$count(exchangeRate, where)).toBe(1);
  });
});

describe("SUNAT", () => {
  it("reads its file", async () => {
    const send = vi.fn(async () => new Response("16/03/2026|3.446|3.453|\n"));
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-17T12:00:00Z") });
    try {
      expect(await sunatRateSource(send)()).toEqual({ date: "2026-03-16", buy: "3.446", sell: "3.453" });
      // As it came on 2026-12-30.
      vi.setSystemTime(new Date("2026-12-30T12:00:00Z"));
      send.mockResolvedValueOnce(new Response("30/12/2026|3.5|3.506|\n"));
      expect(await sunatRateSource(send)()).toEqual({ date: "2026-12-30", buy: "3.5", sell: "3.506" });
      // A day in the future, and a file that nobody updates.
      for (const now of ["2026-03-15T12:00:00Z", "2026-03-24T12:00:00Z"]) {
        vi.setSystemTime(new Date(now));
        await expect(sunatRateSource(send)()).rejects.toThrow("unexpected date: 2026-03-16");
      }
    } finally {
      vi.useRealTimers();
    }
    expect(send).toHaveBeenCalledWith("https://www.sunat.gob.pe/a/txt/tipoCambio.txt", expect.anything());
  });

  it.each([
    "",
    "<html></html>",
    "16/03/2026|0|0|",
    "16/03/2026|3.5|3.4|",
    "31/02/2026|3.4|3.5|",
    "16/03/2026|3.4||",
    "16/03/2026|3.4.5|3.5|",
  ])("rejects %j", (text) => {
    expect(() => parseSunatRate(text)).toThrow("Unexpected exchange rate from SUNAT");
  });

  it("fails when it answers an error, and is the source outside development", async () => {
    await expect(sunatRateSource(async () => new Response("", { status: 503 }))()).rejects.toThrow("503");
    expect(createRateSource(env)).toBe(fakeRateSource);
    expect(createRateSource({ ...env, ERP_ENV: "production" })).not.toBe(fakeRateSource);
  });
});
