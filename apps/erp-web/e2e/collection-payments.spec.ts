import type { Page } from "@playwright/test";
import { daysAgo, openShopWithCredit, shown } from "./debt-data";
import { expect, test } from "./helpers";

const CUSTOMER = "Constructora Prueba S.A.";
const openForm = async (page: Page) => {
  await page.getByRole("button", { name: "Registrar cobro" }).click();
  const form = page.getByRole("dialog", { name: "Registrar cobro" });
  await expect(form).toBeVisible();
  return {
    form,
    received: form.getByLabel("Monto recibido"),
    method: form.getByLabel("Medio de pago"),
    send: form.getByRole("button", { name: "Registrar cobro" }),
  };
};

test("a payment for two documents, the oldest first, and the owner voids it", async ({ page, tenant }) => {
  const { addCustomer, sellBefore } = await openShopWithCredit(tenant);
  const { id } = await addCustomer(CUSTOMER);
  await sellBefore(5, id, "80");
  await sellBefore(40, id, "100.10");
  await tenant.signIn("sales");
  await page.goto(`/collections/debts/${id}`);
  const { form, received, method, send } = await openForm(page);
  await expect(form).toContainText(/Debe S\/\s*180\.10/);

  await send.click();
  await expect(form.getByText("Escribe cuánto recibiste.")).toBeVisible();
  await expect(form.getByText("Elige cómo te pagó.")).toBeVisible();
  await received.fill("500");
  await expect(form.getByText(/Es más de lo que debe/)).toBeVisible();
  await received.fill("120");
  await expect(form.getByRole("listitem").getByRole("textbox")).toHaveCount(2);
  const [first, second] = [form.getByLabel("Factura F001-2"), form.getByLabel("Factura F001-1")];
  await expect(first).toHaveValue("100.10");
  await expect(second).toHaveValue("19.90");
  // By hand: the total follows.
  await second.fill("80.01");
  await expect(form.getByRole("listitem").getByRole("alert")).toHaveText(/Debe S\/\s*80\.00\./);
  await second.fill("30");
  await expect(received).toHaveValue("130.10");
  await method.selectOption({ label: "Transferencia" });
  await form.getByLabel("N.º de operación").fill("BCP 0012");
  await form.getByLabel("Fecha del cobro").fill(shown(daysAgo(1)));
  await send.click();
  await expect(form).toBeHidden();
  const soles = page.getByRole("region", { name: "Soles" });
  await expect(soles.getByRole("row").last()).toContainText(/130\.10.*50\.00/);

  await soles.getByRole("link", { name: "Cobro: Transferencia BCP 0012" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Cobro de S\/\s*130\.10/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Comprobantes" }).getByRole("row")).toHaveText([
    /Comprobante/,
    /Factura F001-2.*100\.10.*0\.00/,
    /Factura F001-1.*30\.00.*50\.00/,
  ]);
  await expect(page.getByRole("button", { name: "Anular cobro" })).toHaveCount(0);

  await tenant.signIn("owner");
  await page.reload();
  await page.getByRole("button", { name: "Anular cobro" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Motivo").fill("Era de otro cliente");
  await page.route("**/api/v1/collections/**", (route) => route.abort());
  await dialog.getByRole("button", { name: "Anular cobro" }).click();
  await expect(page.getByText("No se pudo cargar la información")).toBeAttached();
  await expect(dialog.getByLabel("Motivo")).toHaveValue("Era de otro cliente");
  await page.unroute("**/api/v1/collections/**");
  await dialog.getByRole("button", { name: "Anular cobro" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Motivo: Era de otro cliente.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Anular cobro" })).toHaveCount(0);
  await page.getByRole("link", { name: CUSTOMER }).click();
  await expect(soles.getByRole("row").last()).toContainText("180.10");
  await expect(soles).not.toContainText("BCP 0012");
});

test("a lost answer does not register it twice, and one refused can be corrected", async ({ page, tenant }) => {
  const { addCustomer, sell, collect } = await openShopWithCredit(tenant);
  const { id } = await addCustomer(CUSTOMER);
  const document = await sell(id, "100");
  await page.goto(`/collections/debts/${id}`);
  const { form, received, method, send } = await openForm(page);
  await method.selectOption({ label: "Efectivo" });
  await expect(form.getByLabel("N.º de operación")).toHaveCount(0);
  await received.fill("40");
  await page.route(
    "**/api/v1/collections",
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await send.click();
  await expect(form.getByRole("alert")).toContainText("No hay conexión con el servidor");
  // Corrected before sending it again: it is still the same payment.
  await received.fill("41");
  await send.click();
  await expect(form.getByRole("alert")).toContainText("Este cobro ya se registró");
  await received.fill("40");
  await send.click();
  await expect(form).toBeHidden();
  const total = page.getByRole("region", { name: "Soles" }).getByRole("row").last();
  await expect(total).toContainText(/40\.00.*60\.00/);

  // Someone else is paid meanwhile.
  const again = await openForm(page);
  await again.method.selectOption({ label: "Tarjeta" });
  await again.received.fill("60");
  await collect(id, document.id, "50");
  await again.send.click();
  await expect(again.form.getByRole("alert")).toContainText("F001-1 debe S/ 10.00");
  await again.received.fill("10");
  // And now for everything: the form stays, because this one was not saved.
  await collect(id, document.id, "10");
  await again.send.click();
  await expect(again.form.getByRole("alert")).toContainText("F001-1 ya no debe nada.");
  // Not by its role: what is behind the form is hidden from it.
  await expect(page.locator('section[aria-label="Soles"] tr').last()).toContainText(/100\.00.*0\.00/);
  await expect(again.form).toBeVisible();
  await again.form.getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: "Salir sin guardar" }).click();
  await expect(again.form).toBeHidden();
  await expect(total).toContainText(/100\.00.*0\.00/);
  await expect(page.getByRole("button", { name: "Registrar cobro" })).toHaveCount(0);
});

test("one payment for each currency, and the debt of a closed branch can still be paid", async ({ page, tenant }) => {
  const { north, accept, addCustomer, sell } = await openShopWithCredit(tenant);
  const { id } = await addCustomer(CUSTOMER);
  await tenant.write("PUT", `/api/v1/exchange-rates/${daysAgo(0)}`, { buy: "3.7", sell: "3.75" });
  await sell(id, "60", { currency: "USD" });
  await sell(id, "20");
  await accept(await sell(id, "300", { branchId: north.id }));
  await page.goto(`/collections/debts/${id}`);
  await page.getByLabel("Sucursal", { exact: true }).selectOption({ label: "Todas las sucursales" });
  const all = await openForm(page);
  await expect(all.form.getByLabel("Qué deuda paga").getByRole("option")).toHaveCount(3);
  await all.form.getByRole("button", { name: "Cancelar" }).click();
  await page.getByLabel("Sucursal", { exact: true }).selectOption({ label: "Centro" });
  await tenant.write("PATCH", `/api/v1/branches/${north.id}`, { active: false });
  await page.reload();

  const { form, received, method, send } = await openForm(page);
  const account = form.getByLabel("Qué deuda paga");
  await expect(account.getByRole("option")).toHaveText([
    /^Centro, Dólares: US\$\s*60\.00$/,
    /Centro, Soles/,
    /Norte, Soles/,
  ]);
  await account.selectOption({ index: 2 });
  await received.fill("300");
  await method.selectOption({ label: "Retención" });
  await send.click();
  await expect(form).toBeHidden();

  await page.getByRole("link", { name: "Cobranzas" }).last().click();
  await page.getByRole("link", { name: "Cobros" }).click();
  const rows = page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(/Constructora Prueba S\.A\..*Norte.*Retención.*300\.00/);
  await page.getByLabel("Estado", { exact: true }).selectOption({ label: "Anulados" });
  await expect(page.getByText("No hay resultados")).toBeVisible();
});

test("the list of payments is empty, and roles that only look or see nothing", async ({ page, tenant }) => {
  const { addCustomer, sell, collect } = await openShopWithCredit(tenant);
  const { id } = await addCustomer(CUSTOMER);
  await page.goto("/collections/payments");
  await expect(page.getByText("Todavía no hay cobros en Centro")).toBeVisible();
  const document = await sell(id, "100");
  const { collection } = await collect(id, document.id, "40", { reference: "BCP 7" });
  for (const wrong of ["x", "01900000-0000-7000-8000-00000000ffff"]) {
    await page.goto(`/collections/payments/${wrong}`);
    await expect(page.getByText("No encontramos este cobro")).toBeVisible();
  }

  await tenant.signIn("accountant");
  await page.goto("/collections/payments");
  await expect(page.getByRole("cell", { name: "Transferencia BCP 7" })).toBeVisible();
  // Two lines each: no column is squeezed by the name of the customer.
  expect((await page.getByRole("row").last().boundingBox())?.height).toBeLessThan(80);
  await page.getByRole("link", { name: shown(daysAgo(0)) }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Cobro de/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Anular cobro" })).toHaveCount(0);
  await page.goto(`/collections/debts/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: CUSTOMER })).toBeVisible();
  await expect(page.getByRole("button", { name: "Registrar cobro" })).toHaveCount(0);

  await tenant.signIn("warehouse");
  for (const path of ["/collections/payments", `/collections/payments/${collection.id}`]) {
    await page.goto(path);
    await expect(page.getByText("No tienes acceso a las cobranzas")).toBeVisible();
  }
});

test("a payment that a credit note already made money to give back cannot be voided", async ({ page, tenant }) => {
  const { accept, addCustomer, sell, collect } = await openShopWithCredit(tenant);
  const { id } = await addCustomer(CUSTOMER);
  const document = await sell(id, "100");
  await accept(document);
  const { collection } = await collect(id, document.id, "100");
  await page.goto(`/collections/payments/${collection.id}`);
  await page.getByRole("button", { name: "Anular cobro" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Motivo").fill("Era de otro cliente");
  await tenant.write("POST", `/api/v1/sales-documents/${document.id}/credit-notes`, {
    ...{ reasonCode: "06", reason: "Devolvió todo", returnsGoods: true },
  });
  type Payment = { document: { payment: { toReturn: string } } };
  const toReturn = async () =>
    (await tenant.read<Payment>(`/api/v1/sales-documents/${document.id}`)).document.payment.toReturn;
  await expect.poll(toReturn, { timeout: 20_000 }).toBe("100.00");
  await dialog.getByRole("button", { name: "Anular cobro" }).click();
  await expect(dialog.getByRole("alert")).toContainText("parte de ese dinero ya está por devolver al cliente");
  await expect(dialog.getByLabel("Motivo")).toHaveValue("Era de otro cliente");
  await page.goto(`/sales/${document.id}`);
  await expect(page.getByRole("main")).toContainText(/Por devolver al cliente\s*S\/\s*100\.00/);
});
