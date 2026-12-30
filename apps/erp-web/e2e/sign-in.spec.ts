import { randomUUID } from "node:crypto";
import type { APIRequestContext, FullConfig, Page } from "@playwright/test";
import { test as base, expect } from "@playwright/test";

// The real sign-in, from the login page of TicketYa and back. The endpoints are tested in apps/erp-api.

const TICKETYA = "http://localhost:3000";
const PASSWORD = "correct-horse-battery";
/** `database_id` of the local D1 in apps/api/wrangler.jsonc. */
const TICKETYA_DB = "00000000-0000-0000-0000-000000000000";

interface Person {
  id: string;
  email: string;
}

/** TicketYa has no endpoint for these, on purpose: see `ticketyaSql` in apps/erp-api/e2e. */
async function ticketyaSql(config: FullConfig, sql: string) {
  const url = `${config.metadata.ticketyaApiUrl}/cdn-cgi/local/explorer/api/d1/database/${TICKETYA_DB}/raw`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sql }),
  });
  expect(response.ok, await response.text()).toBe(true);
}

const test = base.extend<{
  signUp: (name: string) => Promise<{ person: Person; request: APIRequestContext }>;
  /** A business of TicketYa with its owner, not signed in in this browser. */
  newBusiness: (options?: { erp?: boolean }) => Promise<{ tenantId: string; owner: Person }>;
}>({
  signUp: async ({ playwright }, use) => {
    const contexts: APIRequestContext[] = [];
    await use(async (name) => {
      const request = await playwright.request.newContext({
        baseURL: TICKETYA,
        extraHTTPHeaders: { Origin: TICKETYA },
      });
      contexts.push(request);
      const email = `${randomUUID()}@example.com`;
      const response = await request.post("/api/auth/sign-up/email", { data: { name, email, password: PASSWORD } });
      expect(response.status()).toBe(200);
      return { person: { id: (await response.json()).user.id, email }, request };
    });
    await Promise.all(contexts.map((context) => context.dispose()));
  },
  newBusiness: async ({ signUp }, use, info) => {
    await use(async ({ erp = true } = {}) => {
      const { person, request } = await signUp("Rosa Peña");
      const data = { name: "Ferretería Prueba", slug: randomUUID() };
      const tenantId = (await (await request.post("/api/auth/organization/create", { data })).json()).id;
      const onboarding = { data: { businessName: "Ferretería Prueba" } };
      expect((await request.post("/api/v1/admin/onboarding", onboarding)).status()).toBe(201);
      if (erp) {
        const sql = `UPDATE tenant_settings SET erp_enabled_at = unixepoch() * 1000 WHERE tenant_id = '${tenantId}'`;
        await ticketyaSql(info.config, sql);
      }
      return { tenantId, owner: person };
    });
  },
});

async function fillLogin(page: Page, { email }: Person) {
  await expect(page).toHaveURL(/^http:\/\/localhost:3000\/login/);
  const submit = page.getByRole("button", { name: "Ingresar" });
  // What is typed before React takes over the page is lost.
  await expect(async () => {
    await page.getByLabel("Correo electrónico").fill(email);
    await page.getByLabel("Contraseña").fill(PASSWORD);
    await expect(submit).toBeEnabled({ timeout: 1_000 });
  }).toPass();
  await submit.click();
}

const insideErp = async (page: Page, name: string) => {
  await expect(page).toHaveURL("/sales");
  await expect(page.getByText(name, { exact: true }).filter({ visible: true })).toBeVisible();
};
const signOut = (page: Page) => page.getByRole("button", { name: "Salir" }).click();

test("signs in with the TicketYa account and signs out of both", async ({ page, newBusiness }) => {
  const { owner } = await newBusiness();
  await page.goto("/");
  await expect(page.getByText("Ingresa con tu cuenta de TicketYa para entrar al ERP.")).toBeVisible();
  await fillLogin(page, owner);
  await insideErp(page, "Rosa Peña");

  await signOut(page);
  await expect(page).toHaveURL(/^http:\/\/localhost:3000\/login\?next=/);
  await page.goto(`${TICKETYA}/admin`);
  await expect(page).toHaveURL(`${TICKETYA}/login`);
});

test("goes from TicketYa to the ERP without signing in again", async ({ page, newBusiness }) => {
  const { owner } = await newBusiness();
  await page.goto(`${TICKETYA}/login`);
  await fillLogin(page, owner);
  await page.getByRole("link", { name: "Ir al ERP" }).click();
  await insideErp(page, "Rosa Peña");
});

test("signing out ends the session opened later in TicketYa", async ({ page, context, newBusiness }) => {
  const { owner } = await newBusiness();
  await page.goto("/");
  await fillLogin(page, owner);
  await insideErp(page, "Rosa Peña");
  const ticketya = await context.newPage();
  await ticketya.goto(`${TICKETYA}/admin`);
  await signOut(ticketya);
  await fillLogin(ticketya, owner);
  await expect(ticketya.getByRole("heading", { level: 1, name: "Notas de venta" })).toBeVisible();

  await signOut(page);
  await expect(page).toHaveURL(/^http:\/\/localhost:3000\/login\?next=/);
  await expect(page.getByRole("button", { name: "Ingresar" })).toBeVisible();
  await ticketya.reload();
  await expect(ticketya).toHaveURL(`${TICKETYA}/login`);
});

test("a business without the ERP sees why, and can use another account", async ({ page, newBusiness }) => {
  const { owner } = await newBusiness({ erp: false });
  await page.goto(`${TICKETYA}/login`);
  await fillLogin(page, owner);
  await expect(page.getByRole("heading", { level: 1, name: "Notas de venta" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ir al ERP" })).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Tu negocio no tiene el ERP" })).toBeVisible();
  await page.getByRole("link", { name: "Ir a TicketYa" }).click();
  await expect(page).toHaveURL(`${TICKETYA}/admin`);

  await page.goto("/");
  // A click before React takes over the page does nothing.
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Entrar con otra cuenta" }).click();
  await fillLogin(page, (await newBusiness()).owner);
  await insideErp(page, "Rosa Peña");
});

test("someone without a role sees why, and enters once they have one", async ({ page, signUp, newBusiness }, info) => {
  const { tenantId, owner } = await newBusiness();
  const { person } = await signUp("Luis Soto");
  const values = [randomUUID(), tenantId, person.id, "member"].map((value) => `'${value}'`).join(", ");
  await ticketyaSql(
    info.config,
    `INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (${values}, 0)`,
  );
  await page.goto("/");
  await fillLogin(page, person);
  await expect(page.getByRole("heading", { name: "Todavía no tienes acceso" })).toBeVisible();
  await expect(page.getByText("Pídeselo al dueño del negocio.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Ir a TicketYa" })).toBeVisible();

  const ownerPage = await page.context().browser()?.newPage();
  if (!ownerPage) throw new Error("No browser");
  await ownerPage.goto("/");
  await fillLogin(ownerPage, owner);
  await insideErp(ownerPage, "Rosa Peña");
  const origin = { Origin: new URL(ownerPage.url()).origin };
  const company = { ruc: "20999999991", legalName: "Ferretería Prueba S.A.C." };
  const send = { headers: origin, data: company };
  expect((await ownerPage.request.post("/api/v1/company", send)).status()).toBe(201);
  const roles = { headers: origin, data: { roles: ["sales"] } };
  expect((await ownerPage.request.put(`/api/v1/users/${person.id}/roles`, roles)).status()).toBe(200);
  await ownerPage.close();

  await page.getByRole("button", { name: "Reintentar" }).click();
  await insideErp(page, "Luis Soto");
});

test("signing in long after the page was opened still enters", async ({ page, newBusiness }) => {
  const { owner } = await newBusiness();
  await page.goto("/");
  await expect(page).toHaveURL(/^http:\/\/localhost:3000\/login/);
  // It lasts 15 minutes.
  await page.context().clearCookies({ name: "ticketya_erp_state" });
  await fillLogin(page, owner);
  await insideErp(page, "Rosa Peña");
});

test("a refused sign-in offers to try again", async ({ page, newBusiness }) => {
  await page.goto("/api/auth/callback?code=x&state=y");
  await expect(page.getByRole("heading", { name: "No pudimos completar tu ingreso" })).toBeVisible();
  await page.getByRole("link", { name: "Volver a entrar" }).click();
  await fillLogin(page, (await newBusiness()).owner);
  await insideErp(page, "Rosa Peña");
});

test("when the session ends, the screen stays and the sign-in opens in another tab", async ({ page, newBusiness }) => {
  const { owner } = await newBusiness();
  await page.clock.install();
  await page.goto("/");
  await fillLogin(page, owner);
  await insideErp(page, "Rosa Peña");
  await page.context().request.post(`${TICKETYA}/api/auth/sign-out`, { headers: { Origin: TICKETYA }, data: {} });
  const comeBack = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  await comeBack();
  const notice = page.getByRole("alert").filter({ hasText: "Tu sesión terminó." });
  await expect(notice).toBeVisible();
  const [tab] = await Promise.all([
    page.context().waitForEvent("page"),
    notice.getByRole("link", { name: "Inicia sesión de nuevo" }).click(),
  ]);
  await fillLogin(tab, owner);
  await insideErp(tab, "Rosa Peña");
  await comeBack();
  await expect(notice).toHaveCount(0);
});

test("a sign-out that fails says so, and keeps the session", async ({ page, newBusiness }) => {
  await page.goto("/");
  await fillLogin(page, (await newBusiness()).owner);
  await insideErp(page, "Rosa Peña");
  await page.route("**/api/auth/sign-out", (route) => route.abort());
  await signOut(page);
  await expect(page.getByText("No se cerró tu sesión.").filter({ visible: true })).toBeVisible();
  await page.reload();
  await insideErp(page, "Rosa Peña");
});
