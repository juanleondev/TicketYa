import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase } from "../src/testing";
import { findViolations } from "./rules";

let database: TestDatabase;
let client: Client;

beforeAll(async () => {
  database = await createTestDatabase();
  client = new Client({ connectionString: database.url });
  await client.connect();
  await client.query(`
    insert into company (id, tenant_id, ruc, legal_name) values
      ('01900000-0000-7000-8000-00000000000a', 'a', '20999999991', 'A'),
      ('01900000-0000-7000-8000-00000000000b', 'b', '20999999992', 'B');
    insert into audit_log (id, tenant_id, action, entity, entity_id) values
      ('01900000-0000-7000-8000-0000000000aa', 'a', 'company.created', 'company', 'x')`);
});

afterAll(async () => {
  await client?.end();
  await database?.drop();
});

/** Runs statements and undoes them, so each test starts from the same schema. */
async function undone<T>(run: () => Promise<T>): Promise<T> {
  await client.query("begin");
  try {
    return await run();
  } finally {
    await client.query("rollback");
  }
}

describe("no data can be deleted", () => {
  it("every table follows the rules", async () => {
    expect(await findViolations(client)).toEqual([]);
  });

  it.each([
    "delete from company",
    "delete from company where false",
    "truncate company cascade",
    "delete from audit_log",
    "truncate audit_log",
    "update audit_log set action = 'x'",
    "insert into audit_log select * from audit_log on conflict (id) do update set action = 'x'",
    "set local session_replication_role = replica; delete from company",
  ])("rejects: %s", async (statement) => {
    await expect(undone(() => client.query(statement))).rejects.toMatchObject({
      code: "23001",
      message: expect.stringContaining("is not allowed on"),
    });
  });

  it("accepts updates of an entity, such as a soft delete", async () => {
    const result = await undone(() => client.query("update company set deleted_at = now(), deleted_by = 'u'"));
    expect(result.rowCount).toBe(2);
  });
});

describe("the rules find a table that breaks them", () => {
  const good = `id uuid primary key, tenant_id text not null references company (tenant_id) on delete restrict,
    created_at timestamptz not null, updated_at timestamptz not null, deleted_at timestamptz, deleted_by text`;

  it("accepts a correct table", async () => {
    const found = await undone(async () => {
      await client.query(`create table t (${good}, sku text);
        create unique index t_sku_idx on t (tenant_id, sku) where deleted_at is null;
        select erp_protect_table('t')`);
      return findViolations(client);
    });
    expect(found).toEqual([]);
  });

  it.each([
    ["no trigger", `create table t (${good})`, "accepts DELETE or TRUNCATE"],
    [
      "a disabled trigger",
      `create table t (${good}); select erp_protect_table('t'); alter table t disable trigger erp_no_delete`,
      "accepts DELETE or TRUNCATE",
    ],
    ["no tenant", "create table t (id uuid); select erp_protect_ledger('t')", "needs a not null tenant_id"],
    [
      "neither soft delete nor append-only",
      `create table t (${good}); alter table t drop deleted_at, drop deleted_by; select erp_protect_table('t')`,
      "needs soft delete or erp_protect_ledger",
    ],
    ["a float", `create table t (${good}, price float8); select erp_protect_table('t')`, "price must be numeric"],
    [
      "a cascade",
      `create table t (${good}, c text references company (tenant_id) on delete cascade); select erp_protect_table('t')`,
      "must be on delete restrict",
    ],
    [
      "a foreign key without tenant",
      `create table t (${good}, c uuid references company (id) on delete restrict); select erp_protect_table('t')`,
      "must include tenant_id",
    ],
    [
      "a unique index that counts deleted rows",
      `create table t (${good}, sku text); create unique index t_sku_idx on t (tenant_id, sku); select erp_protect_table('t')`,
      "t_sku_idx must be partial",
    ],
    [
      "a partial unique index that counts deleted rows",
      `create table t (${good}, main bool); create unique index t_main_idx on t (tenant_id) where main; select erp_protect_table('t')`,
      "t_main_idx must be partial",
    ],
    [
      "a unique index across tenants",
      `create table t (${good}, sku text); create unique index t_sku_idx on t (lower(sku)) where deleted_at is null; select erp_protect_table('t')`,
      "t_sku_idx must include tenant_id",
    ],
  ])("reports %s", async (_name, statement, problem) => {
    const found = await undone(async () => {
      await client.query(statement);
      return findViolations(client);
    });
    expect(found).toEqual(expect.arrayContaining([expect.stringContaining(problem)]));
  });
});

describe("tenants", () => {
  it("a row cannot reference a parent of another tenant", async () => {
    const insertChild = (tenant: string) =>
      undone(async () => {
        await client.query(`create table child (tenant_id text not null, company_id uuid not null,
          foreign key (tenant_id, company_id) references company (tenant_id, id) on delete restrict)`);
        return client.query("insert into child values ($1, '01900000-0000-7000-8000-00000000000a')", [tenant]);
      });
    expect((await insertChild("a")).rowCount).toBe(1);
    await expect(insertChild("b")).rejects.toMatchObject({ code: "23503" });
  });

  it("a row needs an existing tenant, and a tenant has one company", async () => {
    const id = "01900000-0000-7000-8000-0000000000ff";
    await expect(
      undone(() =>
        client.query(
          `insert into audit_log (id, tenant_id, action, entity, entity_id) values ('${id}', 'nobody', 'x', 'x', 'x')`,
        ),
      ),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      undone(() =>
        client.query(`insert into company (id, tenant_id, ruc, legal_name) values ('${id}', 'a', '20999999993', 'C')`),
      ),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("the RUC has 11 digits", async () => {
    await expect(undone(() => client.query("update company set ruc = '123'"))).rejects.toMatchObject({ code: "23514" });
  });
});
