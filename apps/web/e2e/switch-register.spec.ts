import { type BrowserContext, expect, type Page, type Request, test } from "@playwright/test";
import {
  addFreeItem,
  expectNoteSynced,
  expectVoucherInAdmin,
  openAdminSection,
  openPayment,
  payWithYape,
  setupDevice,
  unlockPos,
  voucherPhoto,
} from "./helpers";

/**
 * One browser that changes from a register to another with something still to send. What each register
 * recorded goes out only as that register, or waits.
 */
const PUSHES = /\/api\/v1\/pos\/(sale-notes|cash-movements|vouchers\/[^/]+)$/;

/** Caja 1 (NV01), open with its seller, and a second register (NV02) in the same store. */
async function setupTwoRegisters(page: Page) {
  await setupDevice(page, "Rosa Seller");
  const { stores } = await (await page.request.get("/api/v1/admin/stores")).json();
  const data = { storeId: stores[0].id, name: "Caja 2", series: "NV02" };
  const headers = { Origin: "http://localhost:3000" };
  expect((await page.request.post("/api/v1/admin/registers", { data, headers })).status()).toBe(201);
}

async function activate(page: Page, series: string) {
  await openAdminSection(page, "Cajas");
  await page
    .getByRole("row", { name: new RegExp(series) })
    .getByRole("button", { name: "Activar este dispositivo" })
    .click();
  await page.getByRole("button", { name: "Activar y abrir caja" }).click();
  await expect(page).toHaveURL(/\/pos$/);
}

const openTab = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Caja" }).getByRole("link", { name, exact: true }).click();

/** A cash movement and a sale paid with Yape, with its photo, that the server has not received. */
async function recordUnsent(page: Page) {
  await page.context().route(PUSHES, (route) => route.abort());
  await openTab(page, "Caja");
  await page.getByRole("button", { name: "Registrar movimiento" }).click();
  const dialog = page.getByRole("dialog", { name: "Movimiento de caja" });
  await dialog.getByRole("button", { name: /100\.00/ }).click();
  await dialog.getByLabel("¿A quién se le presta?").fill("Carlos");
  await dialog.getByRole("button", { name: "Registrar salida" }).click();
  await expect(page.getByText("1 movimiento pendiente")).toBeVisible();
  await openTab(page, "Vender");
  const payment = await payWithYape(page);
  await payment.locator("input[type=file]").setInputFiles(await voucherPhoto(page));
  await expect(payment.getByText("Comprobante adjunto")).toBeVisible();
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(page.getByText("Nota NV01-00000001 emitida")).toBeVisible();
  await expect(page.getByText("1 nota pendiente")).toBeVisible();
}

/** Holds the first request to `url` until `release`. */
async function holdFirst(context: BrowserContext, url: RegExp) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await context.route(
    url,
    async (route) => {
      arrive();
      await released;
      await route.continue();
    },
    { times: 1 },
  );
  return { arrived, release };
}

function recordPushes(context: BrowserContext) {
  const pushes: { path: string; token: string | undefined }[] = [];
  context.on("request", (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET" && PUSHES.test(path)) pushes.push({ path, token: request.headers().authorization });
  });
  return pushes;
}

test("a sync that is running when another register is activated ends as the first one", async ({ page, context }) => {
  await setupTwoRegisters(page);
  await recordUnsent(page);
  const office = await context.newPage();
  await office.goto("/admin");

  await expect(page.getByRole("button", { name: "Sincronizar ahora" })).toBeEnabled();
  await context.unroute(PUSHES);
  const pushes = recordPushes(context);
  const sale = await holdFirst(context, /\/api\/v1\/pos\/sale-notes$/);
  // With the keyboard: on a tablet a notice can cover the button.
  await page.getByRole("button", { name: "Sincronizar ahora" }).press("Enter");
  await sale.arrived;
  await activate(office, "NV02");
  sale.release();

  await unlockPos(office, "Rosa Seller");
  await expectNoteSynced(office, "NV01-00000001");
  await openTab(office, "Caja");
  await expect(office.getByRole("list", { name: "Movimientos" }).getByRole("listitem")).toContainText("Enviado");
  await expect
    .poll(() => pushes.map(({ path }) => path.split("/")[4]))
    .toEqual(["sale-notes", "cash-movements", "vouchers"]);
  expect(new Set(pushes.map(({ token }) => token)).size).toBe(1);
  await expectVoucherInAdmin(office, "NV01-00000001");
});

test("what a register did not send waits, and is sent when it is activated again", async ({ page, context }) => {
  await setupTwoRegisters(page);
  await recordUnsent(page);
  await page.goto("/admin");
  await activate(page, "NV02");
  await context.unroute(PUSHES);
  const pushes = recordPushes(context);
  await unlockPos(page, "Rosa Seller");

  // The second register sells and sends its own.
  await addFreeItem(page, "Brass hinge", "12.00");
  const payment = await openPayment(page);
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(page.getByText("Nota NV02-00000001 emitida")).toBeVisible();
  await expectNoteSynced(page, "NV02-00000001");
  await expect(page.getByRole("button", { name: "Sincronizar ahora" })).toBeEnabled();
  expect(pushes.map(({ path }) => path)).toEqual(["/api/v1/pos/sale-notes"]);

  // Nothing of the first one is lost, and the screen says what it waits for.
  await expect(page.getByRole("link", { name: "Otra caja: 3 por enviar" })).toBeVisible();
  await expect(page.getByRole("banner").getByText(/pendiente/)).toHaveCount(0);
  const notice = page.getByText(/1 nota, 1 movimiento de caja y 1 foto de otra caja \(NV01\)/);
  await expect(notice).toBeVisible();
  const row = page.getByRole("main").getByRole("listitem").filter({ hasText: "NV01-00000001" });
  await expect(row).toContainText("Pendiente");
  await openTab(page, "Caja");
  await expect(notice).toBeVisible();

  await page.goto("/admin");
  await activate(page, "NV01");
  await unlockPos(page, "Rosa Seller");
  await expectNoteSynced(page, "NV01-00000001");
  await expect(notice).toBeHidden();
  await openTab(page, "Caja");
  await expect(page.getByRole("list", { name: "Movimientos" }).getByRole("listitem")).toContainText("Enviado");
  await expectVoucherInAdmin(page, "NV01-00000001");
});

test("a late answer of the previous register does not open the new one with its data", async ({ page, context }) => {
  await setupTwoRegisters(page);
  const office = await context.newPage();
  await office.goto("/admin");
  const bootstrap = /\/api\/v1\/pos\/bootstrap\b/;
  await expect(page.getByRole("button", { name: "Sincronizar ahora" })).toBeEnabled();
  // The new register cannot download its own data yet.
  await context.route(bootstrap, (route) => route.fulfill({ status: 500, json: { error: "Error interno" } }));
  const late = await holdFirst(context, bootstrap);
  await page.getByRole("button", { name: "Sincronizar ahora" }).press("Enter");
  await late.arrived;
  await activate(office, "NV02");
  late.release();

  await expect(office.getByText("Error interno")).toBeVisible();
  await expect(office.getByRole("heading", { name: "Preparando la caja" })).toBeVisible();

  await context.unroute(bootstrap);
  await office.reload();
  await unlockPos(office, "Rosa Seller");
  await expect(office.getByRole("banner")).toContainText("Caja 2");
});

test("a photo that the server refuses stays, and stops no other", async ({ page, context }) => {
  await setupDevice(page, "Rosa Seller");
  const refused: string[] = [];
  const upload = /\/api\/v1\/pos\/vouchers\/[^/]+$/;
  const second = page.waitForResponse((response) => upload.test(response.url()) && response.ok());
  // As when an earlier version uploaded it with the token of another register.
  await context.route(upload, (route) => {
    const url = route.request().url();
    if (refused.length === 0) refused.push(url);
    if (url !== refused[0]) return route.continue();
    return route.fulfill({ status: 409, json: { error: "El comprobante ya existe." } });
  });
  for (const number of [1, 2]) {
    const payment = await payWithYape(page);
    await payment.locator("input[type=file]").setInputFiles(await voucherPhoto(page));
    await expect(payment.getByText("Comprobante adjunto")).toBeVisible();
    await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
    await expect(page.getByText(`Nota NV01-0000000${number} emitida`)).toBeVisible();
  }
  await expect(page.getByTitle("El comprobante ya existe.").first()).toBeVisible();
  await second;
  await expectVoucherInAdmin(page, "NV01-00000002");
  // Once the server takes it, it arrives too: it was still here.
  await context.unroute(upload);
  const uploaded = page.waitForResponse((response) => response.url() === refused[0] && response.ok());
  await page.goto("/pos");
  await uploaded;
  await expectVoucherInAdmin(page, "NV01-00000001");
});
