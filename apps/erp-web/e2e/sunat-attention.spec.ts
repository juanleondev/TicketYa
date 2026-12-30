import type { Page } from "@playwright/test";
import { COMPANY, expect, type Tenant, test } from "./helpers";

const PATH = "/sales/attention";
const banner = (page: Page) => page.getByRole("status").filter({ hasText: "SUNAT" });
const row = (page: Page, text: string) => page.getByRole("row").filter({ hasText: text });

interface Attention {
  total: number;
  sending: string;
  documents: { id: string; status: string }[];
}
const attention = (tenant: Tenant) => tenant.read<Attention>("/api/v1/sunat-attention");

async function setUp(tenant: Tenant) {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  const { branches } = await tenant.read<{ branches: { id: string }[] }>("/api/v1/branches");
  const branchId = branches[0]?.id as string;
  /** The fake SUNAT answers what the line asks for. */
  const issue = async (scenario: string) => {
    const lines = [{ description: `Taladro [sunat:${scenario}]`, quantity: "1", unitPrice: "118" }];
    const body = {
      branchId,
      type: "boleta",
      customerId: null,
      lines,
      payment: { condition: "cash", payments: [{ method: "cash" }] },
    };
    const { document } = await tenant.write<{ document: { id: string } }>("POST", "/api/v1/sales-documents", body);
    return document.id;
  };
  return { branchId, issue };
}
const waitFor = (tenant: Tenant, total: number) =>
  expect.poll(async () => (await attention(tenant)).total, { timeout: 20_000 }).toBe(total);

test("without anything to look at, there is no notice", async ({ page, tenant }) => {
  await setUp(tenant);
  await page.goto(PATH);
  await expect(page.getByText("Todo está en orden")).toBeVisible();
  await page.goto("/sales");
  await expect(page.getByRole("heading", { name: "Ventas" })).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
});

test("the notice is on every screen and leads to what SUNAT rejected, with its reason", async ({ page, tenant }) => {
  const { issue } = await setUp(tenant);
  await issue("rejected");
  await waitFor(tenant, 1);
  await page.goto("/customers");
  await expect(banner(page)).toContainText("1 necesita que lo revises");
  await banner(page).getByRole("link", { name: "Revisar" }).click();
  await expect(page).toHaveURL(PATH);
  await expect(row(page, "SUNAT lo rechazó")).toContainText("Respuesta de SUNAT");
  await expect(row(page, "SUNAT lo rechazó")).toContainText("Emite otro comprobante");
  await expect(page.getByRole("button", { name: /otra vez/ })).toHaveCount(0);
  await expect(banner(page)).toHaveCount(0);
});

/** Only an hour after issuing it is delayed, so the panel gets that answer simulated. The document is real. */
async function showDelayed(page: Page, id: string, branchId: string, sending = "on") {
  const document = {
    id,
    branchId,
    type: "boleta",
    series: "B001",
    number: 1,
    customerName: null,
    currency: "PEN",
    total: "118.00",
    issueDate: "2026-12-30",
    lastDay: "2027-01-04",
    status: "pending",
    reason: "delayed",
    issues: [],
  };
  const counts = { due_soon: 0, late: 0, stopped: 0, delayed: 1 };
  await page.route("**/api/v1/sunat-attention?*", (route) =>
    route.fulfill({ json: { page: 1, pageSize: 50, total: 1, sending, counts, documents: [document] } }),
  );
}

test("a delayed one is sent again, and says if it fails", async ({ page, tenant }) => {
  const { branchId, issue } = await setUp(tenant);
  const id = await issue("unavailable");
  type Attempts = { sending: { attempts: { outcome: string | null }[] } };
  const answers = async () => {
    const { sending } = await tenant.read<Attempts>(`/api/v1/sales-documents/${id}/sending`);
    return sending.attempts.filter(({ outcome }) => outcome).length;
  };
  await expect.poll(answers, { timeout: 20_000 }).toBe(1);
  await showDelayed(page, id, branchId);
  await page.goto(PATH);
  const again = page.getByRole("button", { name: "Enviar B001-1 otra vez" });
  await page.route("**/sending/retry", (route) => route.abort(), { times: 1 });
  await again.click();
  await expect(row(page, "todavía no lo acepta").getByRole("alert")).toContainText("No hay conexión");
  await again.click();
  await expect(again).toHaveText("Enviando…");
  await expect(again).toHaveText("Enviar otra vez");
  // Before sending again it asks for it, so there is more than one answer more.
  expect(await answers()).toBeGreaterThan(1);

  await tenant.signIn("accountant");
  await page.reload();
  await expect(row(page, "todavía no lo acepta")).toContainText("Lo seguimos intentando.");
  await expect(again).toHaveCount(0);
});

test("without a certificate it does not say that it is being sent", async ({ page, tenant }) => {
  const { branchId, issue } = await setUp(tenant);
  await showDelayed(page, await issue("unavailable"), branchId, "not_ready");
  await page.goto(PATH);
  await expect(page.getByRole("alert").filter({ hasText: "no está lista" })).toContainText("No se está enviando nada");
  await expect(row(page, "todavía no lo acepta")).not.toContainText("seguimos intentando");
  await expect(page.getByRole("button", { name: /otra vez/ })).toHaveCount(0);
  await page.getByRole("link", { name: "Revisa tu certificado" }).click();
  await expect(page).toHaveURL("/settings/sunat");
});

test("one with wrong data is not to be sent again as it is", async ({ page, tenant }) => {
  const { issue } = await setUp(tenant);
  await issue("invalid");
  await waitFor(tenant, 1);
  await page.goto(PATH);
  await expect(row(page, "dato errado")).toContainText("conserva su número");
  await expect(page.getByRole("button", { name: /otra vez/ })).toHaveCount(0);
});

test("those of other branches are not forgotten", async ({ page, tenant }) => {
  const { issue } = await setUp(tenant);
  await issue("rejected");
  await waitFor(tenant, 1);
  await tenant.write("POST", "/api/v1/branches", { name: "Norte", establishmentCode: "0001" });
  await page.goto("/customers");
  await page.getByLabel("Sucursal").selectOption("Norte");
  await expect(banner(page)).toContainText("1 necesita que lo revises");
  await banner(page).getByRole("link", { name: "Revisar" }).click();
  await expect(page.getByText("Hay 1 más en otras sucursales")).toBeVisible();
  await page.getByLabel("Sucursal").selectOption("Todas las sucursales");
  await expect(page.getByRole("columnheader", { name: "Sucursal" })).toBeVisible();
  await expect(row(page, "SUNAT lo rechazó")).toBeVisible();
});

test("the owner resumes the paused sending, from the panel or the settings", async ({ page, tenant }) => {
  const { issue } = await setUp(tenant);
  await issue("account_blocked");
  await expect.poll(async () => (await attention(tenant)).sending, { timeout: 20_000 }).toBe("paused");
  await page.goto("/settings/sunat");
  await expect(banner(page)).toContainText("El envío a SUNAT está en pausa");
  const alert = page.getByRole("alert").filter({ hasText: "en pausa" });
  await expect(alert).toContainText("Respuesta de SUNAT");
  await banner(page).getByRole("link", { name: "Revisar" }).click();
  await expect(page).toHaveURL(PATH);
  await page.route("**/sunat-sending/resume", (route) => route.abort(), { times: 1 });
  await alert.getByRole("button", { name: "Reanudar envío" }).click();
  await expect(alert).toContainText("No hay conexión");
  const resumed = page.waitForResponse((response) => response.url().endsWith("/resume") && response.ok());
  await alert.getByRole("button", { name: "Reanudar envío" }).click();
  await resumed;
  // The login is still wrong, so it does not say that it works.
  await expect(alert).toContainText("Se volvió a pausar");
  const { entries } = await tenant.read<{ entries: { action: string }[] }>("/api/v1/audit-log?entity=sunat_pause");
  expect(entries.map(({ action }) => action)).toContain("sunat_pause.resumed");
});

test("others are told to call the owner", async ({ page, tenant }) => {
  const { branchId, issue } = await setUp(tenant);
  await issue("invalid");
  await issue("account_blocked");
  await expect.poll(async () => (await attention(tenant)).sending, { timeout: 20_000 }).toBe("paused");
  await tenant.signInAt([branchId], "sales");
  await page.goto(PATH);
  await expect(page.getByText("Avisa al dueño del negocio")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reanudar envío" })).toHaveCount(0);
  await expect(row(page, "dato errado")).toBeVisible();
  await expect(page.getByRole("button", { name: /otra vez/ })).toHaveCount(0);
});

test("says so when it cannot load", async ({ page, tenant }) => {
  await setUp(tenant);
  await page.route("**/api/v1/sunat-attention*", (route) => route.fulfill({ status: 400, json: { error: "Falló." } }));
  await page.goto(PATH);
  await expect(page.getByText("No se pudo cargar la información")).toBeVisible();
});
