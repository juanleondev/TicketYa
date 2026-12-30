import type { Page } from "@playwright/test";
import { daysAgo, openShopWithCredit, shown } from "./debt-data";
import { expect, test } from "./helpers";

const CUSTOMER = "Constructora Prueba S.A.";
const PENDING = "/collections/pending-refunds";
const rowsOf = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
const openForm = async (page: Page, row = 0) => {
  await rowsOf(page).nth(row).getByRole("button", { name: "Devolver" }).click();
  const form = page.getByRole("dialog", { name: "Devolver dinero" });
  await expect(form).toBeVisible();
  return {
    form,
    amount: form.getByLabel("Monto que devuelves"),
    method: form.getByLabel("Medio de pago"),
    send: form.getByRole("button", { name: "Registrar devolución" }),
  };
};

test("the owner gives money back in parts, and voids one", async ({ page, tenant }) => {
  const { addCustomer, credit } = await openShopWithCredit(tenant);
  await page.goto("/collections");
  await page.getByRole("link", { name: "Por devolver" }).click();
  await expect(page.getByText("No hay dinero por devolver en Centro")).toBeVisible();
  await credit((await addCustomer(CUSTOMER)).id, "100");
  await page.reload();
  await expect(rowsOf(page)).toHaveText([/Constructora Prueba S\.A\..*Nota de crédito.*Factura F001-1.*100\.00/]);

  const { form, amount, method, send } = await openForm(page);
  await expect(form).toContainText("de la Factura F001-1");
  await expect(amount).toHaveValue("100.00");
  await amount.fill("100.01");
  await form.getByLabel("Fecha de la devolución").fill(shown(daysAgo(1)));
  await send.click();
  await expect(form.getByText(/Es más de lo que falta devolver: S\/\s*100\.00/)).toBeVisible();
  await expect(form.getByText(`La venta fue el ${shown(daysAgo(0))}.`)).toBeVisible();
  await expect(form.getByText("Elige cómo lo devuelves.")).toBeVisible();
  await expect(method.getByRole("option", { name: "Retención" })).toHaveCount(0);
  await amount.fill("30.5");
  await form.getByLabel("Fecha de la devolución").fill(shown(daysAgo(0)));
  await method.selectOption({ label: "Transferencia" });
  await form.getByLabel("N.º de operación").fill("BCP 0012");
  await send.click();
  await expect(form).toBeHidden();
  await expect(rowsOf(page)).toContainText(/69\.50/);

  await page.getByRole("link", { name: "Devoluciones" }).click();
  await expect(rowsOf(page)).toHaveText([/Factura F001-1.*Transferencia.*BCP 0012.*30\.50/]);
  // Three lines at most: no column is squeezed by the name of the customer.
  expect((await rowsOf(page).boundingBox())?.height).toBeLessThan(80);
  await page.getByRole("link", { name: shown(daysAgo(0)) }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Devolución de S\/\s*30\.50/ })).toBeVisible();
  await page.getByRole("button", { name: "Anular devolución" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Motivo").fill("Era de otro cliente");
  await dialog.getByRole("button", { name: "Anular devolución" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Motivo: Era de otro cliente.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Anular devolución" })).toHaveCount(0);

  await page.getByRole("link", { name: "Devoluciones" }).click();
  await page.getByLabel("Estado", { exact: true }).selectOption({ label: "Vigentes" });
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await page.getByLabel("Estado", { exact: true }).selectOption({ label: "Anuladas" });
  await expect(rowsOf(page)).toContainText("Anulada");
  await page.getByRole("link", { name: "Por devolver" }).click();
  await expect(rowsOf(page)).toContainText("100.00");
});

test("a lost answer does not give it back twice, nor two people at once", async ({ page, tenant }) => {
  const { addCustomer, credit } = await openShopWithCredit(tenant);
  await credit((await addCustomer(CUSTOMER)).id, "100");
  await page.goto(PENDING);
  const { form, amount, method, send } = await openForm(page);
  await amount.fill("40");
  await method.selectOption({ label: "Efectivo" });
  await expect(form.getByLabel("N.º de operación")).toHaveCount(0);
  await page.route(
    "**/api/v1/refunds",
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await send.click();
  await expect(form.getByRole("alert")).toContainText("No hay conexión con el servidor");
  await amount.fill("41");
  await send.click();
  await expect(form.getByRole("alert")).toContainText("Esta devolución ya se registró");
  await amount.fill("40");
  await send.click();
  await expect(form).toBeHidden();
  await expect(rowsOf(page)).toContainText("60.00");

  // The answer is lost again and the form is closed: the next one starts from what is really left.
  const lost = await openForm(page);
  await lost.amount.fill("20");
  await lost.method.selectOption({ label: "Efectivo" });
  await page.route("**/api/v1/refunds**", async (route) => {
    if (route.request().method() === "POST") await route.fetch();
    await route.abort();
  });
  await lost.send.click();
  await expect(lost.form.getByRole("alert")).toContainText("No hay conexión con el servidor");
  await lost.form.getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: "Salir sin guardar" }).click();
  await page.unroute("**/api/v1/refunds**");
  // Whether the list could refresh or not.
  await page.reload();
  const { pending: left } = await tenant.read<{ pending: { creditId: string }[] }>("/api/v1/refunds/pending");
  const other = { creditId: left[0]?.creditId, method: "cash" };
  await expect(rowsOf(page)).toContainText("40.00");
  await tenant.write("POST", "/api/v1/refunds", { ...other, amount: "10" });

  // Someone else gives the rest back meanwhile: the form stays, because this one was not saved.
  const again = await openForm(page);
  await expect(again.amount).toHaveValue("30.00");
  await tenant.write("POST", "/api/v1/refunds", { ...other, amount: "30" });
  await again.method.selectOption({ label: "Tarjeta" });
  await again.send.click();
  await expect(again.form.getByRole("alert")).toContainText("Este dinero ya se devolvió.");
  await expect(page.getByText("No hay dinero por devolver en Centro")).toBeAttached();
  await expect(again.form).toBeVisible();
});

test("all the branches, a sale without a customer, and what each role can do", async ({ page, tenant }) => {
  const { north, addCustomer, credit } = await openShopWithCredit(tenant);
  await credit((await addCustomer(CUSTOMER)).id, "100");
  await credit(null, "20", { branchId: north.id, type: "boleta" });
  await page.goto(PENDING);
  await expect(rowsOf(page)).toHaveCount(1);
  await page.getByLabel("Sucursal", { exact: true }).selectOption({ label: "Todas las sucursales" });
  await expect(rowsOf(page)).toHaveText([/Centro/, /Norte.*Sin cliente.*Boleta B002-1.*20\.00/]);
  const { form, method, send } = await openForm(page, 1);
  await method.selectOption({ label: "Efectivo" });
  await send.click();
  await expect(form).toBeHidden();
  await expect(rowsOf(page)).toHaveCount(1);
  await page.getByRole("link", { name: "Devoluciones" }).click();
  await rowsOf(page).getByRole("link").click();
  await expect(page.getByRole("heading", { level: 1, name: /Devolución de/ })).toBeVisible();
  await expect(page.getByText("Sin cliente", { exact: true })).toBeVisible();
  const detail = page.url();
  for (const wrong of ["x", "01900000-0000-7000-8000-00000000ffff"]) {
    await page.goto(`/collections/refunds/${wrong}`);
    await expect(page.getByText("No encontramos esta devolución")).toBeVisible();
  }

  await tenant.signIn("accountant");
  await page.goto(PENDING);
  await expect(page.getByRole("cell", { name: CUSTOMER })).toBeVisible();
  await expect(page.getByRole("button", { name: "Devolver" })).toHaveCount(0);
  await page.goto(detail);
  await expect(page.getByRole("heading", { level: 1, name: /Devolución de/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Anular devolución" })).toHaveCount(0);

  await tenant.signIn("warehouse");
  for (const path of [PENDING, "/collections/refunds", detail]) {
    await page.goto(path);
    await expect(page.getByText("No tienes acceso a las cobranzas")).toBeVisible();
  }
});
