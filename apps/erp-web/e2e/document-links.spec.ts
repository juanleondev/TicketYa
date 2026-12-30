import type { Page } from "@playwright/test";
import { expect, type Tenant, test } from "./helpers";

/** A boleta in the first branch. The fake SUNAT answers what the line asks for. */
async function issueFor(tenant: Tenant, scenario: string) {
  const { branches } = await tenant.read<{ branches: { id: string }[] }>("/api/v1/branches");
  const lines = [{ description: `Taladro [sunat:${scenario}]`, quantity: "1", unitPrice: "118" }];
  const payment = { condition: "cash", payments: [{ method: "cash" }] };
  const body = { branchId: branches[0]?.id, type: "boleta", customerId: null, lines, payment };
  return (await tenant.write<{ document: { id: string } }>("POST", "/api/v1/sales-documents", body)).document.id;
}
const COMPANY = { ruc: "20999999991", legalName: "Ferretería Prueba S.A.C." };
const section = (page: Page) => page.getByRole("region", { name: "Enlace para el cliente" });
const address = (page: Page) => page.getByRole("textbox", { name: "Enlace del comprobante" });

test("the link is made, copied and opened without an account, until it is turned off", async ({
  page,
  tenant,
  browser,
}) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  const id = await issueFor(tenant, "accepted");
  await page.addInitScript(() => {
    navigator.clipboard.writeText = async (text) => {
      document.body.setAttribute("data-copied", text);
    };
  });
  await page.goto(`/sales/${id}`);
  await section(page).getByRole("button", { name: "Crear enlace" }).click({ timeout: 20_000 });
  const url = await address(page).inputValue();
  expect(url).toMatch(/\/d\/[\w-]{43}$/);
  await expect(page.getByText("con un enlace", { exact: true })).toBeVisible();
  await section(page).getByRole("button", { name: "Copiar enlace" }).click();
  await expect(section(page).getByRole("button", { name: "Enlace copiado" })).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-copied", url);

  // Another browser, where nobody signed in.
  const visitor = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const customer = await visitor.newPage();
  await customer.addInitScript(() => {
    window.print = () => document.body.setAttribute("data-printed", document.title);
  });
  await customer.goto(url);
  await expect(customer).toHaveTitle("Comprobante electrónico");
  await expect(customer.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex, nofollow/);
  await expect(customer.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  await expect(customer.getByRole("heading", { level: 1 })).toHaveText("Boleta de venta electrónica B001-1");
  await expect(customer.getByText("SUNAT aceptó este comprobante.")).toBeVisible();
  await expect(customer.getByText("S/ 118.00").last()).toBeVisible();
  expect(await customer.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const download = customer.waitForEvent("download");
  await customer.getByRole("button", { name: "Descargar XML" }).click();
  expect((await download).suggestedFilename()).toBe("20999999991-03-B001-1.xml");
  await customer.getByRole("button", { name: "Guardar PDF o imprimir" }).click();
  await expect(customer.locator("body")).toHaveAttribute("data-printed", "20999999991-03-B001-1");
  await customer.emulateMedia({ media: "print" });
  await expect(customer.locator(".print-job")).toContainText("Representación impresa de la boleta de venta");
  await expect(customer.getByRole("heading", { level: 1 })).toBeHidden();
  await customer.emulateMedia({ media: null });

  await section(page).getByRole("button", { name: "Desactivar enlace" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Desactivar" }).click();
  await expect(section(page).getByRole("button", { name: "Crear enlace" })).toBeVisible();
  await expect(address(page)).toHaveCount(0);
  await customer.reload();
  await expect(customer.getByText("Este enlace no existe o ya no funciona.")).toBeVisible();
  await expect(customer.getByRole("button", { name: /PDF|XML/ })).toHaveCount(0);
  await visitor.close();
});

test("a pending one says so, and one that SUNAT rejected is not shown", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  const id = await issueFor(tenant, "unavailable");
  const { link } = await tenant.write<{ link: { token: string } }>("POST", `/api/v1/sales-documents/${id}/link`);
  await page.goto(`/d/${link.token}`);
  await expect(page.getByText("Pendiente: SUNAT todavía no lo acepta.")).toBeVisible();
  await expect(page.getByText("SUNAT aceptó")).toHaveCount(0);

  const rejected = await issueFor(tenant, "rejected");
  await page.goto(`/sales/${rejected}`);
  await expect(page.getByText("No es válido y su número")).toBeVisible({ timeout: 20_000 });
  await expect(section(page)).toHaveCount(0);

  await page.goto("/d/B001-1");
  await expect(page.getByText("Este enlace no está completo.")).toBeVisible();
});

test("the warehouse does not see the link", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  const id = await issueFor(tenant, "accepted");
  await tenant.write("POST", `/api/v1/sales-documents/${id}/link`);
  await tenant.signIn("warehouse");
  await page.goto(`/sales/${id}`);
  await expect(page.getByText("Movimientos de stock")).toBeVisible();
  await expect(section(page)).toHaveCount(0);
});

test("without permission of the browser it is left to copy by hand, and a lost connection can be tried again", async ({
  page,
  tenant,
}) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  const id = await issueFor(tenant, "accepted");
  const { link } = await tenant.write<{ link: { token: string } }>("POST", `/api/v1/sales-documents/${id}/link`);
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("not allowed"));
  });
  await page.goto(`/sales/${id}`);
  await section(page).getByRole("button", { name: "Copiar enlace" }).click();
  await expect(section(page).getByRole("alert")).toContainText("Cópialo desde el recuadro.");
  expect(await page.evaluate(() => window.getSelection()?.toString())).toContain(link.token);

  await page.route("**/api/public-documents/**", (route) => route.abort());
  await page.goto(`/d/${link.token}`);
  await expect(page.getByText("No hay conexión con el servidor.")).toBeVisible({ timeout: 15_000 });
  await page.unroute("**/api/public-documents/**");
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("B001-1");
});
