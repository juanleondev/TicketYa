import { ACTING_AS_HEADER } from "../src/lib/session";
import { COMPANY } from "./helpers";
import {
  authorize,
  ERP_APP,
  expect,
  location,
  openErp,
  PASSWORD,
  setErp,
  signIn,
  TICKETYA_APP,
  test,
  ticketyaSql,
} from "./ticketya";

const ME = "/api/v1/me";
const EXPIRED = `${ERP_APP}/login?error=expired`;
const RETRY = `${ERP_APP}/api/auth/login?retry`;
const NO_ERP = `${ERP_APP}/login?error=no-erp`;

test("the owner signs in to the ERP with their TicketYa account", async ({ newBusiness }) => {
  const { tenantId, owner } = await newBusiness();
  expect((await owner.erp.get(ME)).status()).toBe(401);
  await signIn(owner);
  const me = await owner.erp.get(ME);
  expect(me.status()).toBe(200);
  expect(await me.json()).toEqual({
    tenantId,
    user: { id: owner.id, name: "Rosa Peña" },
    roles: ["owner"],
    branches: "all",
  });
});

test("a screen opened with another account is refused", async ({ newBusiness }) => {
  const { tenantId, owner } = await newBusiness();
  await signIn(owner);
  const acting = (tenant: string, user: string) =>
    owner.erp.get(ME, { headers: { [ACTING_AS_HEADER]: encodeURIComponent(JSON.stringify([tenant, user])) } });
  expect((await acting(tenantId, owner.id)).status()).toBe(200);
  expect((await acting(tenantId, "other")).status()).toBe(409);
  expect((await acting("other", owner.id)).status()).toBe(409);
});

test("without a TicketYa session, it asks to sign in there first", async ({ newBusiness }) => {
  const { owner } = await newBusiness();
  await owner.pos.post("/api/auth/sign-out", { data: {} });
  const login = location(await authorize(owner));
  expect(login.pathname).toBe("/login");
  expect(login.searchParams.get("next")).toMatch(/^\/api\/v1\/erp\/authorize\?state=[\w-]{43}$/);
});

test("a business without the ERP cannot enter, also after having it", async ({ newBusiness }, info) => {
  const { tenantId, owner } = await newBusiness({ erp: false });
  expect(location(await authorize(owner)).href).toBe(NO_ERP);

  await setErp(info.config, tenantId, true);
  await signIn(owner);
  await setErp(info.config, tenantId, false);
  expect((await owner.erp.get(ME)).status()).toBe(401);
  expect(location(await authorize(owner)).href).toBe(NO_ERP);
});

test("someone without a role in the ERP gets 403, also an admin of TicketYa", async ({ newBusiness, newMember }) => {
  const business = await newBusiness();
  await openErp(business);
  for (const role of ["admin", "member"] as const) {
    const person = await newMember(business, role);
    await signIn(person);
    const response = await person.erp.get("/api/v1/company");
    expect(response.status()).toBe(403);
    expect(await response.json()).toEqual({ error: "Todavía no tienes acceso al ERP. Pídeselo al dueño del negocio." });
  }
});

test("a business never sees another one", async ({ newBusiness }) => {
  const [a, b] = [await newBusiness(), await newBusiness()];
  await openErp(a);
  await signIn(b.owner);
  expect((await b.owner.erp.get("/api/v1/company")).status()).toBe(404);
  expect((await b.owner.erp.patch("/api/v1/company", { data: { legalName: "Otra" } })).status()).toBe(404);
  expect((await (await a.owner.erp.get("/api/v1/company")).json()).company.legalName).toBe(COMPANY.legalName);
});

test("signing out of TicketYa ends the access to the ERP", async ({ newBusiness }) => {
  const { owner } = await newBusiness();
  await signIn(owner);
  expect((await owner.pos.post("/api/auth/sign-out", { data: {} })).status()).toBe(200);
  expect((await owner.erp.get(ME)).status()).toBe(401);
});

test("signing out of the ERP ends the TicketYa session too", async ({ newBusiness }) => {
  const { owner } = await newBusiness();
  await signIn(owner);
  const { cookies } = await owner.erp.storageState();
  const token = cookies.find(({ name }) => name === "ticketya_erp")?.value;
  for (let i = 0; i < 2; i++) {
    const response = await owner.erp.post("/api/auth/sign-out");
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ next: `${TICKETYA_APP}/api/v1/erp/sign-out` });
  }
  expect((await owner.pos.get("/api/v1/admin/me")).status()).toBe(401);
  // A copy of the token does not work either.
  expect((await owner.erp.get(ME, { headers: { Cookie: `ticketya_erp=${token}` } })).status()).toBe(401);
});

test("signing out ends the session open in TicketYa now, not only the one of the ERP", async ({ newBusiness }) => {
  const { owner } = await newBusiness();
  await signIn(owner);
  // They left TicketYa and entered again: the ERP tab still has the first session.
  await owner.pos.post("/api/auth/sign-out", { data: {} });
  await owner.pos.post("/api/auth/sign-in/email", { data: { email: owner.email, password: PASSWORD } });
  expect((await owner.pos.get("/api/v1/admin/me")).status()).toBe(200);
  const { next } = await (await owner.erp.post("/api/auth/sign-out")).json();
  const form = { headers: { Origin: ERP_APP }, maxRedirects: 0 };
  expect(location(await owner.pos.post(new URL(next).pathname, form)).href).toBe(`${ERP_APP}/api/auth/login`);
  expect((await owner.pos.get("/api/v1/admin/me")).status()).toBe(401);
});

test("a damaged state cookie does not block the sign-in", async ({ newBusiness }) => {
  const { owner } = await newBusiness();
  const login = await owner.erp.get("/api/auth/login", {
    headers: { Cookie: "ticketya_erp_state=broken" },
    maxRedirects: 0,
  });
  expect(location(login).searchParams.get("state")).toMatch(/^[\w-]{43}$/);
});

test("leaving the business ends the access", async ({ newBusiness, newMember }, info) => {
  const business = await newBusiness();
  await openErp(business);
  const person = await newMember(business);
  await business.owner.erp.put(`/api/v1/users/${person.id}/roles`, { data: { roles: ["sales"] } });
  await signIn(person);
  expect((await person.erp.get(ME)).status()).toBe(200);
  await ticketyaSql(info.config, `UPDATE member SET user_id = '${business.owner.id}' WHERE user_id = '${person.id}'`);
  expect((await person.erp.get(ME)).status()).toBe(401);
  expect(location(await authorize(person)).href).toBe(NO_ERP);
});

test.describe("callback", () => {
  test("a code works once, also when repeated at the same time", async ({ newBusiness }) => {
    const { owner } = await newBusiness();
    const { pathname, search } = location(await authorize(owner));
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => owner.erp.get(pathname + search, { maxRedirects: 0 })),
    );
    const ends = responses.map((response) => location(response).href.replace(ERP_APP, "")).sort();
    expect(ends).toEqual(["/?signed-in=1", ...Array.from({ length: 4 }, () => "/login?error=expired")]);
    expect((await owner.erp.get(ME)).status()).toBe(200);
  });

  test("refuses the code of another browser", async ({ newBusiness }) => {
    const [attacker, victim] = [(await newBusiness()).owner, (await newBusiness()).owner];
    const { pathname, search } = location(await authorize(attacker));
    // With no sign-in under way, and with one of their own.
    const steal = async () => location(await victim.erp.get(pathname + search, { maxRedirects: 0 })).href;
    expect(await steal()).toBe(RETRY);
    await authorize(victim);
    expect(await steal()).toBe(RETRY);
    expect((await victim.erp.get(ME)).status()).toBe(401);
  });

  test("refuses an expired, unknown or missing code", async ({ newBusiness }, info) => {
    const { owner } = await newBusiness();
    const callback = location(await authorize(owner));
    await ticketyaSql(info.config, `UPDATE erp_session SET code_expires_at = 1 WHERE user_id = '${owner.id}'`);
    const expired = await owner.erp.get(callback.pathname + callback.search, { maxRedirects: 0 });
    expect(location(expired).href).toBe(EXPIRED);
    const state = callback.searchParams.get("state");
    const queries = {
      [`code=unknown&state=${state}`]: EXPIRED,
      [`state=${state}`]: RETRY,
      "code=x": EXPIRED,
      "": EXPIRED,
    };
    for (const [query, end] of Object.entries(queries)) {
      expect(location(await owner.erp.get(`/api/auth/callback?${query}`, { maxRedirects: 0 })).href).toBe(end);
    }
    expect((await owner.erp.get(ME)).status()).toBe(401);
  });

  test("starts over once when the browser lost its state", async ({ newBusiness }) => {
    const { owner } = await newBusiness();
    // Without cookies, as after the 15 minutes of the state one.
    const get = async (url: URL) =>
      location(await owner.erp.get(url.pathname + url.search, { headers: { Cookie: "" }, maxRedirects: 0 }));
    const again = await get(location(await authorize(owner)));
    expect(again.href).toBe(RETRY);
    const target = await get(again);
    const second = location(await owner.pos.get(target.pathname + target.search, { maxRedirects: 0 }));
    // A browser that keeps none stops here; the others enter.
    expect((await get(second)).href).toBe(EXPIRED);
    const done = await owner.erp.get(second.pathname + second.search, { maxRedirects: 0 });
    expect(location(done).href).toBe(`${ERP_APP}/?signed-in=1`);
    expect((await owner.erp.get(ME)).status()).toBe(200);
  });

  test("two tabs can sign in at once", async ({ newBusiness }) => {
    const { owner } = await newBusiness();
    const tabs = [location(await authorize(owner)), location(await authorize(owner))];
    for (const { pathname, search } of tabs) {
      expect(location(await owner.erp.get(pathname + search, { maxRedirects: 0 })).href).toBe(
        `${ERP_APP}/?signed-in=1`,
      );
    }
    expect((await owner.erp.get(ME)).status()).toBe(200);
  });
});

test("writes are refused from any other page", async ({ newBusiness }) => {
  const { owner } = await newBusiness();
  await signIn(owner);
  for (const origin of ["https://ticketya-web-pr-1.jjleoncamilo.workers.dev", "http://localhost:3000", "null", ""]) {
    const headers = { Origin: origin };
    expect((await owner.erp.post("/api/v1/company", { headers, data: COMPANY })).status()).toBe(403);
    expect((await owner.erp.post("/api/auth/sign-out", { headers })).status()).toBe(403);
  }
  expect((await owner.erp.get("/api/v1/company")).status()).toBe(404);
  expect((await owner.erp.post("/api/v1/company", { headers: { Origin: ERP_APP }, data: COMPANY })).status()).toBe(201);
});

test("the production configuration signs in with __Host- cookies", async ({ newBusiness, playwright }, info) => {
  const { tenantId, owner } = await newBusiness();
  // Playwright does not send Secure cookies over HTTP, so they go by hand.
  const production = await playwright.request.newContext({ baseURL: info.config.metadata.productionUrl });
  const cookieOf = (header = "") => header.split(";")[0] ?? "";
  const login = await production.get("/api/auth/login", { maxRedirects: 0 });
  const target = location(login);
  expect(target.origin).toBe("https://ticketya-web.jjleoncamilo.workers.dev");
  const stateCookie = cookieOf(login.headers()["set-cookie"]);
  expect(stateCookie).toMatch(/^__Host-ticketya_erp_state=/);

  const callback = location(await owner.pos.get(target.pathname + target.search, { maxRedirects: 0 }));
  const done = await production.get(callback.pathname + callback.search, {
    headers: { Cookie: stateCookie },
    maxRedirects: 0,
  });
  const cookie = cookieOf(done.headers()["set-cookie"]);
  expect(cookie).toMatch(/^__Host-ticketya_erp=/);
  const me = await production.get(ME, { headers: { Cookie: cookie } });
  expect(await me.json()).toMatchObject({ tenantId, roles: ["owner"] });
  await production.dispose();
});

test("nothing of the service between both APIs is a route", async ({ newBusiness }) => {
  const { owner } = await newBusiness();
  for (const path of ["ErpService", "v1/erp", "v1/erp/redeem", "v1/erp/identity", "v1/erp/members"]) {
    expect((await owner.pos.get(`/api/${path}`)).status()).toBe(404);
  }
});
