import { schema } from "@ticketya/erp-db";
import { describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { Bindings } from "../src/types";
import { createTenant, env, useDb } from "./helpers";

const db = useDb();
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const production = { ERP_ENV: "production", ERP_APP_URL: "https://erp.test", TICKETYA_APP_URL: "https://pos.test" };

function request(path: string, init: RequestInit = {}, bindings: Partial<Bindings> = {}) {
  return app.request(path, init, { ...env, ...production, ...bindings }, ctx);
}

/** TicketYa answers `methods`; everything else is as if the session did not exist. */
const ticketya = (methods: Partial<Bindings["TICKETYA"]>) => ({ TICKETYA: { ...env.TICKETYA, ...methods } });

describe("sign-in cookies over HTTPS", () => {
  it("have the __Host- prefix and what it needs", async () => {
    const login = await request("/api/auth/login");
    expect(login.status).toBe(302);
    const [stateCookie = ""] = login.headers.getSetCookie();
    expect(stateCookie).toMatch(
      /^__Host-ticketya_erp_state=[\w-]{43}; Max-Age=900; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    );
    const state = stateCookie.split(/[=;]/)[1];
    expect(login.headers.get("Location")).toBe(`https://pos.test/api/v1/erp/authorize?state=${state}`);

    const callback = await request(
      `/api/auth/callback?code=c&state=${state}`,
      { headers: { Cookie: `__Host-ticketya_erp_state=${state}` } },
      ticketya({ redeemCode: async () => "token" }),
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get("Location")).toBe("/?signed-in=1");
    expect(callback.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^__Host-ticketya_erp=token; Max-Age=2592000; Path=\/; HttpOnly; Secure; SameSite=Lax$/),
    ]);
  });

  it("are not read without the prefix, which another Worker could plant", async () => {
    const getIdentity = vi.fn(async () => null);
    const planted = await request("/api/v1/me", { headers: { Cookie: "ticketya_erp=x" } }, ticketya({ getIdentity }));
    expect(planted.status).toBe(401);
    expect(getIdentity).not.toHaveBeenCalled();

    const redeemCode = vi.fn(async () => "token");
    const callback = await request(
      "/api/auth/callback?code=c&state=x",
      { headers: { Cookie: "ticketya_erp_state=x" } },
      ticketya({ redeemCode }),
    );
    expect(callback.headers.get("location")).toBe("/login?error=expired");
    expect(redeemCode).not.toHaveBeenCalled();
  });
});

describe("when TicketYa does not answer", () => {
  it("explains it at the end of the sign-in", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const state = "f".repeat(43);
    const callback = await request(
      `/api/auth/callback?code=c&state=${state}`,
      { headers: { Cookie: `__Host-ticketya_erp_state=${state}` } },
      ticketya({ redeemCode: async () => Promise.reject(new Error("down")) }),
    );
    expect(callback.headers.get("location")).toBe("/login?error=unavailable");
  });

  const headers = { Cookie: "__Host-ticketya_erp=token", Origin: production.ERP_APP_URL };

  it.each([
    ["is down", async () => Promise.reject(new Error("down"))],
    ["answers something else", async () => ({ user: "x" }) as never],
  ])("answers 503 and not 401 if it %s", async (_, getIdentity) => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const response = await request("/api/v1/me", { headers }, ticketya({ getIdentity }));
    expect(response.status).toBe(503);
  });

  it("does not say that the session ended", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const signOut = () => Promise.reject(new Error("down"));
    const response = await request("/api/auth/sign-out", { method: "POST", headers }, ticketya({ signOut }));
    expect(response.status).toBe(503);
    expect(response.headers.getSetCookie()).toEqual([]);
  });
});

it("a session of one tenant has no role in another", async () => {
  const [a, b] = [await createTenant(db), await createTenant(db)];
  await db.insert(schema.userAccess).values({ tenantId: a.tenantId, userId: "u", roles: ["sales"] });
  const me = (tenantId: string) =>
    request(
      "/api/v1/me",
      { headers: { Cookie: "__Host-ticketya_erp=token" } },
      ticketya({ getIdentity: async () => ({ tenantId, user: { id: "u", name: "Ana" }, isOwner: false }) }),
    );
  expect(await (await me(a.tenantId)).json()).toMatchObject({ roles: ["sales"] });
  expect((await me(b.tenantId)).status).toBe(403);
});

describe("when TicketYa cannot give the stores", () => {
  const broken = ticketya({
    getIdentity: async () => ({ tenantId: `t-${crypto.randomUUID()}`, user: { id: "u", name: "Ana" }, isOwner: true }),
    listStores: async () => {
      throw new Error("not deployed yet");
    },
  });
  const headers = { Cookie: "__Host-ticketya_erp=token", Origin: "https://erp.test" };
  const message = { error: "No pudimos leer tus tiendas de TicketYa. Inténtalo de nuevo en unos minutos." };

  it("says so, and links nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const stores = await request("/api/v1/stores", { headers }, broken);
    expect([stores.status, await stores.json()]).toEqual([503, message]);
    const body = JSON.stringify({ name: "Norte", establishmentCode: "0001", storeId: "s" });
    const json = { ...headers, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() };
    const created = await request("/api/v1/branches", { method: "POST", headers: json, body }, broken);
    expect([created.status, await created.json()]).toEqual([503, message]);
  });
});
