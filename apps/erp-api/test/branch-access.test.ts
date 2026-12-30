import { readdirSync, readFileSync } from "node:fs";
import { schema } from "@ticketya/erp-db";
import { and, eq, getTableColumns, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { BranchAccess, lockBranchRow } from "../src/lib/branch-access";
import { handleError } from "../src/lib/errors";
import { type Branches, branchScope, DEV_SESSION_HEADER, type Role } from "../src/lib/session";
import { inTransaction } from "../src/lib/transaction";
import { type Write, write } from "../src/lib/write";
import { requireBranch } from "../src/middleware/branch";
import { withDb } from "../src/middleware/db";
import { requireSession } from "../src/middleware/session";
import { createBranch, holdActiveBranch, holdActiveWarehouse } from "../src/services/branches";
import { takeNumber } from "../src/services/document-series";
import type { AppEnv } from "../src/types";
import { createTenant, env, useDb, writeAs } from "./helpers";

const { auditLog, documentSeries, warehouse } = schema;
const db = useDb();
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

/**
 * Areas whose data belongs to the whole company. Every other route needs `requireBranch`: add an
 * area here only if nothing it reads or writes is kept per branch, and say why.
 */
const SHARED_BY_THE_COMPANY: Record<string, string> = {
  "audit-log": "owners only",
  branches: "their names are needed to name the other end of a transfer; only the owner changes them",
  brands: "product catalog",
  carriers: "saved to fill in guides, in any branch",
  company: "one per business",
  drivers: "saved to fill in guides, in any branch",
  "exchange-rates": "one per day",
  "igv-rates": "one per business",
  me: "the session",
  parties: "customers and suppliers are shared",
  "product-families": "product catalog",
  "product-groups": "product catalog",
  products: "one catalog and one price list; what each branch has of them is stock",
  "sunat-account": "one per business, owners only",
  "sunat-guide-account": "the same",
  "sunat-sending": "the pause of the whole business, owners only",
  stores: "owners only",
  units: "product catalog",
  users: "everyone reads the names, to say who did something; the rest is for owners only",
  vehicles: "saved to fill in guides, in any branch",
  warehouses: "their names are needed to say where there is stock; only the owner changes them",
};

/** Services that use tables with a branch without checking it. */
const UNCHECKED_SERVICES: Record<string, string> = {
  "recovered-documents.ts": "called with the sale or the document already held by who checked its branch",
  "register-sale-reports.ts": "the system tells TicketYa, no user asks",
  "audit-log.ts": "owners only, who see every branch; only reads the names of branches and warehouses",
  "branches.ts": "the branches themselves, and what checks them",
  "catalog-feed.ts": "asked by TicketYa, not by a user, and only for what everyone may read: the stock",
  "parties.ts": "shared by the company, see above; only asks whether a draft uses one",
  "products.ts": "the same",
  "purchase-drafts.ts": "answers yes or no for the whole company",
  "sunat-alerts.ts": "a job of the system, answers nobody",
  "sunat-deadlines.ts": "only what makes a document urgent; whoever reads them checks the branch",
  "register-sale-follow.ts": "a job of the system, answers nobody",
  "register-sale-money.ts": "a condition for the queries of others, which check it",
  "sendable.ts": "only for the queue, which acts for the whole business",
  "guide-sending.ts": "only for the queue, which acts for the whole business",
  "users.ts": "gives the access",
  "warehouses.ts": "shared by the company, see above",
  "stock-count-import.ts": "`lockOpenCount` checks the branch of the count before anything is read",
};

describe("no endpoint can forget the branch", () => {
  const routes = app.routes.filter(({ path }) => path.startsWith("/api/v1/") && path !== "/api/v1/*");
  const area = (path: string) => path.split("/")[3] ?? "";
  const protectedAreas = new Set(
    routes.filter(({ handler }) => handler === requireBranch).map(({ path }) => area(path)),
  );

  it("every area checks it, or is listed as shared by the company", () => {
    expect(protectedAreas).toContain("document-series");
    const areas = [...new Set(routes.map(({ path }) => area(path)))];
    expect(areas.filter((name) => !protectedAreas.has(name) && !SHARED_BY_THE_COMPANY[name])).toEqual([]);
    expect(
      Object.keys(SHARED_BY_THE_COMPANY).filter((name) => protectedAreas.has(name) || !areas.includes(name)),
    ).toEqual([]);
  });

  it("in a protected area, the check covers every route", () => {
    for (const name of protectedAreas) {
      const first = routes.find(({ path }) => area(path) === name);
      expect(first).toMatchObject({ handler: requireBranch, method: "ALL", path: `/api/v1/${name}/*` });
    }
  });

  it("every service that uses a table with a branch checks it", () => {
    const tables = Object.entries(schema)
      .filter(([, table]) => is(table, PgTable))
      .filter(([, table]) => {
        const columns = Object.values(getTableColumns(table as PgTable)).map(({ name }) => name);
        return columns.some((name) => /(^|_)(branch|warehouse)_id$/.test(name));
      })
      .map(([name]) => name);
    expect(tables).toContain("documentSeries");
    const folder = new URL("../src/services/", import.meta.url);
    const unchecked = readdirSync(folder).filter((file) => {
      const source = readFileSync(new URL(file, folder), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
      return (
        tables.some((table) => new RegExp(`\\b${table}\\b`).test(source)) &&
        !/\bbranches\.(where|assertCanWrite)\(|\b(lockBranchRow|holdActiveBranch|holdActiveWarehouse)\(/.test(source)
      );
    });
    expect(unchecked.filter((file) => !UNCHECKED_SERVICES[file])).toEqual([]);
  });
});

describe("branchScope", () => {
  it.each<[Role[], Branches, Branches, Branches]>([
    [["owner"], [], "all", "all"],
    [["sales"], [], [], []],
    [["sales"], ["a"], ["a"], ["a"]],
    [["warehouse"], "all", "all", "all"],
    [["accountant"], ["a"], "all", []],
    [["accountant"], "all", "all", []],
    [["sales", "accountant"], ["a"], "all", ["a"]],
    [["owner", "accountant"], ["a"], "all", "all"],
  ])("%j with %j reads %j and writes %j", (roles, branches, read, write) => {
    expect(branchScope({ roles, branches })).toEqual({ read, write });
  });
});

async function twoBranches() {
  const { tenantId } = await createTenant(db);
  const add = (name: string, establishmentCode: string) =>
    writeAs(db, tenantId, (w) => createBranch(w, { name, establishmentCode }));
  return { tenantId, a: (await add("A", "0000")).id, b: (await add("B", "0001")).id };
}

describe("rows of a branch", () => {
  it("are locked only by who writes there, and not found by who cannot read it", async () => {
    const { tenantId, a, b } = await twoBranches();
    const as = <T>(access: BranchAccess, run: (hold: Pick<Write, "tx" | "tenantId" | "branches">) => Promise<T>) =>
      inTransaction(db, (tx) => run({ tx, tenantId, branches: access }));
    const seller = new BranchAccess({ read: [a], write: [a] });
    const reader = new BranchAccess({ read: "all", write: [a] });
    const rowsOf = (branchId: string) =>
      db
        .select()
        .from(documentSeries)
        .where(and(eq(documentSeries.tenantId, tenantId), eq(documentSeries.branchId, branchId)));
    const [[own], [other]] = [await rowsOf(a), await rowsOf(b)];
    if (!own || !other) throw new Error("no series");
    const lock = (access: BranchAccess, id: string) =>
      as(access, (hold) => lockBranchRow(hold, documentSeries, id, "Serie no encontrada."));
    expect(await lock(seller, own.id)).toEqual(own);
    await expect(lock(seller, other.id)).rejects.toMatchObject({ status: 404, message: "Serie no encontrada." });
    await expect(lock(reader, other.id)).rejects.toMatchObject({
      status: 403,
      message: "En esta sucursal solo puedes consultar.",
    });

    // The same when something is created there.
    const refused = { status: 403, message: "No tienes acceso a esta sucursal." };
    expect(await as(seller, (hold) => holdActiveBranch(hold, a))).toMatchObject({ id: a });
    await expect(as(seller, (hold) => holdActiveBranch(hold, b))).rejects.toMatchObject(refused);
    await expect(as(seller, (hold) => takeNumber(hold, b, "factura"))).rejects.toMatchObject(refused);
    const [place] = await db.select().from(warehouse).where(eq(warehouse.branchId, b));
    await expect(as(seller, (hold) => holdActiveWarehouse(hold, place?.id ?? ""))).rejects.toMatchObject(refused);
    expect(await rowsOf(b)).toEqual(expect.arrayContaining([other]));
  });
});

describe("requireBranch", () => {
  afterEach(() => void vi.restoreAllMocks());

  /** A route with the check, called by someone of the branch. */
  function call(
    tenantId: string,
    branches: Branches,
    handler: (c: Parameters<typeof write>[0]) => Promise<unknown>,
    key?: string,
  ) {
    const routes = new Hono<AppEnv>()
      .use(withDb, requireSession, requireBranch)
      .post("/", async (c) => c.json((await handler(c)) as object));
    routes.onError(handleError);
    const session = { tenantId, user: { id: "u1", name: "Ana" }, roles: ["sales"], branches };
    const headers = {
      [DEV_SESSION_HEADER]: encodeURIComponent(JSON.stringify(session)),
      ...(key ? { "Idempotency-Key": key } : {}),
    };
    return routes.request("/", { method: "POST", headers, body: "{}" }, env, ctx);
  }
  const entry = { action: "x.done", entity: "x", entityId: "1" };
  const audits = (tenantId: string) => db.$count(auditLog, eq(auditLog.tenantId, tenantId));

  it("refuses an answer that never checked the branch", async () => {
    const { tenantId, a } = await twoBranches();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await call(tenantId, [a], async () => ({}))).status).toBe(500);
    expect(log).toHaveBeenCalledOnce();
    const checked = await call(tenantId, [a], async (c) => {
      c.get("branches").where(documentSeries.branchId);
      return {};
    });
    expect(checked.status).toBe(200);
  });

  it("undoes a write that never checked the branch", async () => {
    const { tenantId, a } = await twoBranches();
    const before = await audits(tenantId);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await call(tenantId, [a], (c) => write(c, async ({ audit }) => audit(entry).then(() => ({}))));
    expect(response.status).toBe(500);
    expect(await audits(tenantId)).toBe(before);
  });

  it("repeats the saved answer of a request that was sent twice", async () => {
    const { tenantId, a } = await twoBranches();
    const send = () =>
      call(
        tenantId,
        [a],
        (c) =>
          write(c, async (w) => {
            await holdActiveBranch(w, a);
            await w.audit(entry);
            return { ok: true };
          }),
        "same-key-1",
      );
    expect(await (await send()).json()).toEqual({ ok: true });
    const again = await send();
    expect(again.headers.get("Idempotency-Replayed")).toBe("true");
    expect(await again.json()).toEqual({ ok: true });
  });

  it("says what to do to someone without a branch", async () => {
    const { tenantId } = await twoBranches();
    const response = await call(tenantId, [], async () => ({}));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "Todavía no tienes una sucursal asignada. Pídesela al dueño del negocio.",
    });
  });
});
