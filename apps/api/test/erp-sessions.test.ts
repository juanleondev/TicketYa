import { createExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import type { ErpService as ErpServiceContract } from "@ticketya/contracts";
import { createDb, schema } from "@ticketya/db";
import type { AdminMeResponse } from "@ticketya/shared";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { ErpService } from "../src/entrypoints/erp";
import { createOnboardedOwner, createOwner, signUp, TestClient } from "./helpers";

const SECRET = "erp-service-secret";
const STATE = "s".repeat(43);
const AUTHORIZE = `/v1/erp/authorize?state=${STATE}`;
const db = createDb(env.DB);
const erp = exports.ErpService as unknown as ErpServiceContract;

async function setErp(tenantId: string, enabledAt: Date | null) {
  await db
    .update(schema.tenantSettings)
    .set({ erpEnabledAt: enabledAt })
    .where(eq(schema.tenantSettings.tenantId, tenantId));
}

/** Owner of a business with the ERP. */
async function createErpOwner() {
  const owner = await createOnboardedOwner();
  await setErp(owner.tenantId, new Date());
  return owner;
}

/** Someone else of the tenant, with an account. */
async function addMember(tenantId: string, role: string) {
  const person = await signUp("Ana");
  await db
    .insert(schema.member)
    .values({ id: crypto.randomUUID(), organizationId: tenantId, userId: person.userId, role, createdAt: new Date() });
  await person.client.json("/auth/organization/set-active", { method: "POST", json: { organizationId: tenantId } });
  return person;
}

const NO_ERP = "http://localhost:3001/login?error=no-erp";
const authorize = (client: TestClient) => client.fetch(AUTHORIZE, { redirect: "manual" });

async function getCode(client: TestClient): Promise<string> {
  const response = await authorize(client);
  expect(response.status).toBe(302);
  return new URL(response.headers.get("location") ?? "").searchParams.get("code") ?? "";
}

async function signIn(client: TestClient): Promise<string> {
  const token = await erp.redeemCode(SECRET, await getCode(client));
  if (!token) throw new Error("The code was refused");
  return token;
}

describe("POST /v1/erp/sign-out", () => {
  const signOut = (client: TestClient, origin: string) =>
    client.fetch("/v1/erp/sign-out", { method: "POST", headers: { Origin: origin }, redirect: "manual" });

  it("ends the session open now, and can be repeated", async () => {
    const { client, userId } = await createErpOwner();
    for (let i = 0; i < 2; i++) {
      const response = await signOut(client, "http://localhost:3001");
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe("http://localhost:3001/api/auth/login");
      expect(response.headers.getSetCookie().join()).toMatch(/session_token=;.*Max-Age=0/);
    }
    expect(await db.select().from(schema.session).where(eq(schema.session.userId, userId))).toEqual([]);
    expect((await client.fetch("/v1/admin/me")).status).toBe(401);
  });

  it("only from the ERP", async () => {
    const { client } = await createErpOwner();
    for (const origin of ["http://localhost:3000", "https://evil.test", "null", ""]) {
      expect((await signOut(client, origin)).status).toBe(403);
    }
    expect((await client.fetch("/v1/admin/me")).status).toBe(200);
  });
});

describe("GET /v1/erp/authorize", () => {
  it("sends the browser to the configured ERP with a code and its state", async () => {
    const { client } = await createErpOwner();
    const response = await client.fetch(`${AUTHORIZE}&redirect_uri=https://evil.test&callback=https://evil.test`, {
      redirect: "manual",
    });
    expect(response.status).toBe(302);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.origin + location.pathname).toBe("http://localhost:3001/api/auth/callback");
    expect(location.searchParams.get("state")).toBe(STATE);
    const code = location.searchParams.get("code") ?? "";
    expect(code).toMatch(/^[\w-]{43}$/);
    // Only the hash is stored.
    expect(JSON.stringify(await db.select().from(schema.erpSession))).not.toContain(code);
  });

  it("asks to sign in first, and comes back", async () => {
    const response = await authorize(new TestClient());
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location") ?? "", "http://localhost:3000");
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toBe(`/api${AUTHORIZE}`);
  });

  it("rejects a missing or malformed state", async () => {
    const { client } = await createErpOwner();
    for (const query of ["", "?state=short", `?state=${"é".repeat(43)}`]) {
      expect((await client.fetch(`/v1/erp/authorize${query}`, { redirect: "manual" })).status).toBe(400);
    }
  });

  it("explains it without the ERP, which is off by default", async () => {
    const onboarded = await createOnboardedOwner();
    for (const { client } of [onboarded, await createOwner(), await signUp()]) {
      expect((await authorize(client)).headers.get("location")).toBe(NO_ERP);
    }
    expect((await onboarded.client.json<AdminMeResponse>("/v1/admin/me")).erpUrl).toBeNull();
    await setErp(onboarded.tenantId, new Date());
    expect((await authorize(onboarded.client)).headers.get("location")).toContain("/api/auth/callback?code=");
    const { erpUrl } = await onboarded.client.json<AdminMeResponse>("/v1/admin/me");
    expect(erpUrl).toBe("http://localhost:3001/api/auth/login");
  });

  it("enters the business that has the ERP when the active one does not", async () => {
    const { tenantId } = await createErpOwner();
    const person = await addMember(tenantId, "member");
    const own = await person.client.json<{ id: string }>("/auth/organization/create", {
      method: "POST",
      json: { name: "Own", slug: crypto.randomUUID() },
    });
    await person.client.json("/v1/admin/onboarding", { method: "POST", json: { businessName: "Own" } }, 201);
    const entered = async () => (await erp.getIdentity(SECRET, await signIn(person.client)))?.tenantId;
    expect(await entered()).toBe(tenantId);
    // With the ERP in both, the active one.
    await setErp(own.id, new Date());
    expect(await entered()).toBe(own.id);
  });

  it("never extends the session, because it cannot send the new cookie", async () => {
    const { client, userId } = await createErpOwner();
    // Better Auth renews a session one day after the last time.
    const expiresAt = new Date(Date.now() + 2 * 24 * 60 * 60_000);
    const ofUser = eq(schema.session.userId, userId);
    await db.update(schema.session).set({ expiresAt }).where(ofUser);
    const current = async () => (await db.select().from(schema.session).where(ofUser))[0]?.expiresAt;
    expect((await authorize(client)).status).toBe(302);
    await client.json("/v1/admin/me");
    expect(await current()).toEqual(expiresAt);
    const renewed = await client.fetch("/auth/get-session");
    expect(renewed.headers.getSetCookie().join()).toContain("session_token");
    expect((await current())?.getTime()).toBeGreaterThan(expiresAt.getTime());
  });

  it("refuses someone who left the business", async () => {
    const { tenantId } = await createErpOwner();
    const person = await addMember(tenantId, "member");
    await db.delete(schema.member).where(eq(schema.member.userId, person.userId));
    expect((await authorize(person.client)).headers.get("location")).toBe(NO_ERP);
  });
});

/** Message of a failed call. `expect().rejects` leaves unhandled rejections with the promises of a binding. */
async function errorOf(call: () => Promise<unknown>): Promise<string | null> {
  try {
    await call();
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

describe("ErpService", () => {
  it("exchanges a code once, also when two requests arrive together", async () => {
    const { client, userId, tenantId } = await createErpOwner();
    const code = await getCode(client);
    const tokens = await Promise.all([1, 2, 3].map(() => erp.redeemCode(SECRET, code)));
    const [token, ...others] = tokens.filter((value) => value !== null);
    expect(others).toEqual([]);
    expect(await erp.redeemCode(SECRET, code)).toBeNull();
    expect(await erp.getIdentity(SECRET, token ?? "")).toEqual({
      tenantId,
      user: { id: userId, name: "Owner" },
      isOwner: true,
    });
    expect(JSON.stringify(await db.select().from(schema.erpSession))).not.toContain(token);
  });

  it("refuses an expired or unknown code", async () => {
    const { client, userId } = await createErpOwner();
    const code = await getCode(client);
    await db
      .update(schema.erpSession)
      .set({ codeExpiresAt: new Date(Date.now() - 1) })
      .where(eq(schema.erpSession.userId, userId));
    expect(await erp.redeemCode(SECRET, code)).toBeNull();
    expect(await erp.redeemCode(SECRET, "unknown")).toBeNull();
    expect(await erp.getIdentity(SECRET, code)).toBeNull();
  });

  it("says who is not the owner", async () => {
    const { tenantId } = await createErpOwner();
    for (const role of ["admin", "member"]) {
      const person = await addMember(tenantId, role);
      const identity = await erp.getIdentity(SECRET, await signIn(person.client));
      expect(identity).toEqual({ tenantId, user: { id: person.userId, name: "Ana" }, isOwner: false });
    }
  });

  it("forgets the session when the user signs out of TicketYa", async () => {
    const { client } = await createErpOwner();
    const token = await signIn(client);
    await client.json("/auth/sign-out", { method: "POST", json: {} });
    expect(await erp.getIdentity(SECRET, token)).toBeNull();
  });

  it("forgets the session when it expires, the user leaves or the ERP is turned off", async () => {
    const { tenantId } = await createErpOwner();
    const person = await addMember(tenantId, "member");
    const token = await signIn(person.client);
    const works = async () => (await erp.getIdentity(SECRET, token)) !== null;
    expect(await works()).toBe(true);

    await setErp(tenantId, null);
    expect(await works()).toBe(false);
    await setErp(tenantId, new Date());
    expect(await works()).toBe(true);

    const ofPerson = eq(schema.session.userId, person.userId);
    await db
      .update(schema.session)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(ofPerson);
    expect(await works()).toBe(false);
    await db
      .update(schema.session)
      .set({ expiresAt: new Date(Date.now() + 60_000) })
      .where(ofPerson);
    expect(await works()).toBe(true);

    await db
      .delete(schema.member)
      .where(and(eq(schema.member.userId, person.userId), eq(schema.member.organizationId, tenantId)));
    expect(await works()).toBe(false);
  });

  it("signs out of both products, and only that session", async () => {
    const { client, email } = await createErpOwner();
    const other = new TestClient();
    await other.json("/auth/sign-in/email", { method: "POST", json: { email, password: "correct-horse-battery" } });
    const [token, otherToken] = [await signIn(client), await signIn(other)];

    await erp.signOut(SECRET, token);
    await erp.signOut(SECRET, token);
    await erp.signOut(SECRET, "unknown");
    expect(await erp.getIdentity(SECRET, token)).toBeNull();
    expect((await client.fetch("/v1/admin/me")).status).toBe(401);
    expect(await erp.getIdentity(SECRET, otherToken)).not.toBeNull();
    expect((await other.fetch("/v1/admin/me")).status).toBe(200);
  });

  it("ends the TicketYa session even if the ERP one was already revoked", async () => {
    const { client, userId } = await createErpOwner();
    const token = await signIn(client);
    await db.update(schema.erpSession).set({ revokedAt: new Date() }).where(eq(schema.erpSession.userId, userId));
    expect(await erp.getIdentity(SECRET, token)).toBeNull();
    await erp.signOut(SECRET, token);
    expect((await client.fetch("/v1/admin/me")).status).toBe(401);
  });

  it("lists the people of the tenant, and says who only has a PIN", async () => {
    const { client, tenantId, userId, email } = await createErpOwner();
    const person = await addMember(tenantId, "member");
    await createErpOwner();
    await client.json("/v1/admin/sellers", { method: "POST", json: { name: "Beto", pin: "1234" } }, 201);
    const seller = { id: expect.any(String), email: expect.any(String), isOwner: false };
    expect(await erp.listMembers(SECRET, tenantId)).toEqual([
      { id: person.userId, name: "Ana", email: person.email, isOwner: false, onlyPin: false },
      { ...seller, name: "Beto", onlyPin: true },
      { id: userId, name: "Owner", email, isOwner: true, onlyPin: false },
    ]);
  });

  it("lists the stores of the tenant, deactivated ones included", async () => {
    const { client, tenantId } = await createErpOwner();
    const { stores } = await client.json<{ stores: { id: string; name: string }[] }>("/v1/admin/stores");
    const { store } = await client.json<{ store: { id: string } }>(
      "/v1/admin/stores",
      { method: "POST", json: { name: "Zona Norte", address: "Jr. Lima 1" } },
      201,
    );
    await client.json(`/v1/admin/stores/${store.id}`, { method: "PATCH", json: { active: false } });
    await createErpOwner();
    expect(await erp.listStores(SECRET, tenantId)).toEqual([
      ...stores.map(({ id, name }) => ({ id, name, active: true })),
      { id: store.id, name: "Zona Norte", active: false },
    ]);
    expect(await erp.listStores(SECRET, "unknown")).toEqual([]);
  });

  it("refuses every call without the shared secret", async () => {
    const { client, tenantId } = await createErpOwner();
    const code = await getCode(client);
    for (const secret of ["", "wrong", undefined as unknown as string]) {
      for (const call of [
        () => erp.redeemCode(secret, code),
        () => erp.getIdentity(secret, "x"),
        () => erp.signOut(secret, "x"),
        () => erp.listMembers(secret, tenantId),
        () => erp.listStores(secret, tenantId),
        () => erp.confirmMessages(secret, tenantId, ["x"]),
        () => erp.readMessage(secret, tenantId, "x"),
        () => erp.listSales(secret, tenantId, { from: "2026-12-01T05:00:00Z", to: "2026-12-02T05:00:00Z" }),
      ]) {
        expect(await errorOf(call)).toBe("Wrong ERP_SERVICE_SECRET");
      }
    }
    expect(await erp.redeemCode(SECRET, code)).not.toBeNull();
  });
});

it("ErpService refuses every call when the secret is not configured", async () => {
  const service = new ErpService(createExecutionContext(), { ...env, ERP_SERVICE_SECRET: undefined });
  expect(await errorOf(() => service.listMembers("", "x"))).toBe("ERP_SERVICE_SECRET is not set");
  expect(await errorOf(() => service.listMembers("undefined", "x"))).toBe("ERP_SERVICE_SECRET is not set");
});

it("signs in with __Host- cookies over HTTPS", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const https = { ...env, APP_URL: "https://pos.test" };
  const send = (path: string, init: RequestInit) => app.request(`https://pos.test/api${path}`, init, https);
  const signedUp = await send("/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://pos.test" },
    body: JSON.stringify({ email: `${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "A" }),
  });
  const [cookie = ""] = signedUp.headers.getSetCookie();
  expect(cookie).toMatch(/^__Host-better-auth\.session_token=/);
  expect(cookie).toMatch(/; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
  const [pair = ""] = cookie.split(";");
  const session = async (value: string) => (await send("/auth/get-session", { headers: { cookie: value } })).json();
  expect(await session(pair)).toMatchObject({ user: { name: "A" } });
  // The same value under a name that another Worker could plant.
  expect(await session(pair.replace("__Host-", "__Secure-"))).toBeNull();
});
