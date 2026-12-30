import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { schema } from "@ticketya/erp-db";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { handleError } from "../src/lib/errors";
import { DEV_SESSION_HEADER, devSessionsEnabled } from "../src/lib/session";
import { type Write, type WriteOptions, write } from "../src/lib/write";
import { withDb } from "../src/middleware/db";
import { requireSession } from "../src/middleware/session";
import type { AppEnv, Bindings } from "../src/types";
import { createTenant, env, useDb } from "./helpers";

const { auditLog, company } = schema;
const db = useDb();
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

function sessionHeader(tenantId: string) {
  const session = { tenantId, user: { id: "u1", name: "Ana Núñez" }, roles: ["owner"] };
  return { [DEV_SESSION_HEADER]: encodeURIComponent(JSON.stringify(session)) };
}

describe("development sessions", () => {
  const request = (bindings: Partial<Bindings>) =>
    app.request("/api/v1/me", { headers: sessionHeader("t") }, { ...env, ...bindings }, ctx);

  it("work in development", async () => {
    const response = await request({});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ tenantId: "t", user: { name: "Ana Núñez" } });
  });

  it.each(["staging", "production", "preview", "", "Development"])("never work with ERP_ENV %j", async (ERP_ENV) => {
    expect((await request({ ERP_ENV })).status).toBe(401);
  });

  it("do not work when the top-level configuration is deployed by mistake", async () => {
    expect((await request({ ERP_DEV_SESSIONS: undefined })).status).toBe(401);
  });

  it("are off in every environment of wrangler.jsonc", () => {
    const file = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
    const config = JSON.parse(file.replace(/^\s*\/\/.*$/gm, ""));
    const environments: { vars: Bindings }[] = Object.values(config.env);
    expect(environments).toHaveLength(3);
    for (const { vars } of environments) {
      expect(devSessionsEnabled({ ...vars, ERP_DEV_SESSIONS: "on" })).toBe(false);
    }
    expect(devSessionsEnabled(config.vars)).toBe(false);
    expect(file.replace(/^\s*\/\/.*$/gm, "")).not.toContain("ERP_DEV_SESSIONS");
  });
});

/** A route that writes what the test says. */
async function send(
  tenantId: string,
  run: (w: Write) => Promise<unknown>,
  { key, body = "{}", ...options }: WriteOptions & { key?: string; body?: string } = {},
) {
  const test = new Hono<AppEnv>()
    .use(withDb, requireSession)
    .post("/", async (c) => c.json((await write(c, run, options)) as object));
  test.onError(handleError);
  const headers = { ...sessionHeader(tenantId), ...(key ? { "Idempotency-Key": key } : {}) };
  return test.request("/", { method: "POST", headers, body }, env, ctx);
}

const entry = { action: "x.done", entity: "x", entityId: "1" };
const audits = (tenantId: string) => db.$count(auditLog, eq(auditLog.tenantId, tenantId));

describe("write", () => {
  it("runs once per key and repeats the same answer", async () => {
    const { tenantId } = await createTenant(db);
    const run = vi.fn(async ({ audit }: Write) => {
      await audit(entry);
      return { z: randomUUID(), a: null };
    });
    const key = randomUUID();
    const first = await send(tenantId, run, { key });
    const second = await send(tenantId, run, { key });
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(await second.text()).toBe(await first.text());
    expect(second.headers.get("Idempotency-Replayed")).toBe("true");
    expect(run).toHaveBeenCalledTimes(1);
    expect(await audits(tenantId)).toBe(1);
  });

  it("runs once when repetitions arrive together", async () => {
    const { tenantId } = await createTenant(db);
    const key = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        send(
          tenantId,
          async ({ tx, audit }) => {
            await tx.execute(sql`select pg_sleep(0.1)`);
            await audit(entry);
            return { id: randomUUID() };
          },
          { key },
        ),
      ),
    );
    const bodies = new Set(await Promise.all(responses.map((response) => response.text())));
    expect(bodies.size).toBe(1);
    expect(await audits(tenantId)).toBe(1);
  });

  it("rejects a key used with other data, and keeps tenants apart", async () => {
    const a = await createTenant(db);
    const b = await createTenant(db);
    const run = async ({ audit }: Write) => {
      await audit(entry);
      return {};
    };
    const key = randomUUID();
    expect((await send(a.tenantId, run, { key })).status).toBe(200);
    expect((await send(a.tenantId, run, { key, body: '{"other":1}' })).status).toBe(422);
    expect((await send(b.tenantId, run, { key })).headers.get("Idempotency-Replayed")).toBeNull();
    expect(await audits(b.tenantId)).toBe(1);
  });

  it("does not keep the key of a request that failed", async () => {
    const { tenantId } = await createTenant(db);
    const key = randomUUID();
    const failing = await send(tenantId, () => Promise.reject(new Error("boom")), { key });
    expect(failing.status).toBe(500);
    expect(await failing.json()).toEqual({ error: "Error interno del servidor." });
    const retry = await send(tenantId, async ({ audit }) => audit(entry).then(() => ({ ok: true })), { key });
    expect(await retry.json()).toEqual({ ok: true });
  });

  it("checks the key", async () => {
    const { tenantId } = await createTenant(db);
    const run = vi.fn();
    expect((await send(tenantId, run, { requireKey: true })).status).toBe(400);
    expect((await send(tenantId, run, { key: "short" })).status).toBe(400);
    expect(run).not.toHaveBeenCalled();
  });

  it("saves nothing without an audit row", async () => {
    const { tenantId, company: before } = await createTenant(db);
    const response = await send(tenantId, async ({ tx }) => {
      await tx.update(company).set({ legalName: "X" }).where(eq(company.id, before.id));
      return {};
    });
    expect(response.status).toBe(500);
    const [after] = await db.select().from(company).where(eq(company.id, before.id));
    expect(after).toEqual(before);
  });

  it("answers 409 when the rows stay locked, and 400 to values the database rejects", async () => {
    const { tenantId } = await createTenant(db);
    const raise = (code: string) =>
      send(tenantId, ({ tx }) =>
        tx.execute(sql.raw(`do $$ begin raise exception 'x' using errcode = '${code}'; end $$`)),
      );
    expect((await raise("55P03")).status).toBe(409);
    expect((await raise("40P01")).status).toBe(409);
    expect((await raise("22P02")).status).toBe(400);
    expect((await raise("23514")).status).toBe(500);
  });
});
