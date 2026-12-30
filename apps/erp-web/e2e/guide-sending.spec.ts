import type { Page } from "@playwright/test";
import { toLimaDateString } from "@ticketya/shared";
import { expect, type Tenant, test } from "./helpers";
import { openShop } from "./stock-data";

const ANSWERED = { timeout: 20_000 };
const section = (page: Page) => page.getByRole("region", { name: "Envío a SUNAT" });
const banner = (page: Page) => page.getByRole("status").filter({ hasText: "SUNAT" });
const review = (page: Page) => banner(page).getByRole("link", { name: "Revisar" });
interface Sending {
  sending: { status: string; attempts: { outcome: string | null }[] };
}

/** A shop, and how to issue a guide of 5 nails that gets that answer from the fake SUNAT. */
async function setUp(tenant: Tenant) {
  const shop = await openShop(tenant);
  await tenant.write("PATCH", "/api/v1/company", { address: "Av. Principal 100", ubigeo: "150101" });
  await tenant.write("PATCH", `/api/v1/branches/${shop.north.id}`, { address: "Av. Norte 20", ubigeo: "150102" });
  const nail = await shop.add("Clavo de acero", { sku: "CLA-2", listPrice: "10" });
  await shop.move(nail, shop.center.warehouseId, "adjustment", "50");
  const { party } = await tenant.write<{ party: { id: string } }>("POST", "/api/v1/parties", {
    isCustomer: true,
    docType: "ruc",
    docNumber: "20999999027",
    name: "Constructora Peñón S.A.",
  });
  const issue = async (scenario: string, more: object = {}) => {
    const { guide } = await tenant.write<{ guide: { id: string } }>("POST", "/api/v1/despatch-guides", {
      branchId: shop.center.id,
      recipientId: party.id,
      reason: { kind: "sale" },
      transportDate: toLimaDateString(new Date()),
      transport: { kind: "private_light" },
      grossWeight: { value: "12" },
      packages: 1,
      destination: { address: "Jr. Obra 5", ubigeo: "150102" },
      lines: [{ productId: nail, quantity: "5" }],
      note: `Frágil [sunat:${scenario}]`,
      ...more,
    });
    return guide.id;
  };
  const sendingOf = async (id: string) => (await tenant.read<Sending>(`/api/v1/despatch-guides/${id}/sending`)).sending;
  const until = (id: string, status: string) =>
    expect.poll(async () => (await sendingOf(id)).status, ANSWERED).toBe(status);
  const answers = async (id: string) => (await sendingOf(id)).attempts.filter(({ outcome }) => outcome).length;
  const untilPaused = () =>
    expect
      .poll(
        async () =>
          (await tenant.read<{ guides: { sending: string } }>("/api/v1/sunat-attention?page=1&pageSize=1")).guides
            .sending,
        ANSWERED,
      )
      .toBe("paused");
  return { shop, issue, until, answers, untilPaused };
}

test("the page of a guide says when SUNAT accepts it, and has its files", async ({ page, tenant }) => {
  const { issue } = await setUp(tenant);
  const id = await issue("accepted");
  await tenant.signIn("warehouse");
  await page.goto(`/despatch-guides/${id}`);
  await expect(section(page)).toContainText("SUNAT la aceptó", ANSWERED);
  await expect(page.getByText("Aceptado", { exact: true })).toBeVisible();
  await expect(page.getByText("Los productos no pueden salir")).toHaveCount(0);
  await expect(section(page).getByRole("listitem")).toHaveCount(2);
  for (const [button, name] of [
    ["Descargar XML", /-09-T001-1\.xml$/],
    ["Descargar CDR", /-09-T001-1\.zip$/],
  ] as const) {
    const download = page.waitForEvent("download");
    await section(page).getByRole("button", { name: button }).click();
    expect((await download).suggestedFilename()).toMatch(name);
  }
  await expect(section(page).getByRole("button", { name: /Intentar/ })).toHaveCount(0);
});

test("one that SUNAT rejects is announced on every screen, with what to do", async ({ page, tenant }) => {
  const { shop, issue, until } = await setUp(tenant);
  const id = await issue("rejected");
  await until(id, "rejected");
  await page.goto("/customers");
  await expect(banner(page)).toContainText("Guías que SUNAT no ha aceptado: 1.");
  await review(page).click();
  const guides = page.getByRole("region", { name: "1 guía por revisar" });
  await expect(guides).toContainText("SUNAT la rechazó");
  await expect(guides).toContainText("Respuesta de SUNAT");
  await expect(guides).toContainText("El dueño debe cerrar esta e indicar dónde están los productos");
  await expect(guides.getByRole("button")).toHaveCount(0);
  await expect(page.getByText("Los comprobantes están en orden")).toBeVisible();

  // From another branch it is not forgotten.
  await page.getByLabel("Sucursal").selectOption("Norte");
  await expect(guides).toHaveCount(0);
  await expect(page.getByText("Hay 1 más en otras sucursales")).toBeVisible();
  await page.getByLabel("Sucursal").selectOption("Todas las sucursales");
  await expect(guides).toContainText("Centro");
  await guides.getByRole("link", { name: "Guía T001-1" }).click();
  await expect(page).toHaveURL(`/despatch-guides/${id}`);
  await expect(section(page)).toContainText("Emite otra guía");
  await expect(section(page).getByRole("button", { name: /Intentar/ })).toHaveCount(0);

  await tenant.signInAt([shop.north.id], "warehouse");
  await page.goto("/customers");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
});

test("one that did not arrive is sent again from its page, and says if it fails", async ({ page, tenant }) => {
  const { issue, answers } = await setUp(tenant);
  const id = await issue("unavailable");
  await expect.poll(() => answers(id), ANSWERED).toBeGreaterThan(0);
  const before = await answers(id);
  await page.goto(`/despatch-guides/${id}`);
  const again = section(page).getByRole("button", { name: "Intentar ahora la guía T001-1" });
  await expect(section(page)).toContainText("Lo seguimos intentando.");
  await expect(section(page)).toContainText("Plazo de envío: vence mañana.");
  await page.route("**/sending/retry", (route) => route.abort(), { times: 1 });
  await again.click();
  await expect(section(page).getByRole("alert")).toContainText("No hay conexión");
  await again.click();
  await expect(again).toHaveText("Enviando…");
  await expect(again).toHaveText("Intentar ahora");
  expect(await answers(id)).toBeGreaterThan(before);

  await tenant.signIn("accountant");
  await page.reload();
  await expect(section(page)).toContainText("Lo seguimos intentando.");
  await expect(again).toHaveCount(0);
});

test("the owner resumes the paused guides, and the documents never stopped", async ({ page, tenant }) => {
  const { shop, issue, untilPaused } = await setUp(tenant);
  const id = await issue("account_blocked");
  await untilPaused();
  await page.goto("/settings/sunat");
  await expect(banner(page)).toContainText("El envío de guías a SUNAT está en pausa.");
  const alert = page.getByRole("alert").filter({ hasText: "en pausa" });
  await expect(alert).toHaveCount(1);
  await expect(alert).toContainText("Respuesta de SUNAT");
  await page.goto(`/despatch-guides/${id}`);
  await expect(section(page)).toContainText("Seguirá cuando se reanude el envío de guías.");
  await expect(section(page).getByRole("button", { name: /Intentar/ })).toHaveCount(0);
  await review(page).click();
  await page.route("**/sunat-sending/guides/resume", (route) => route.abort(), { times: 1 });
  const resume = alert.getByRole("button", { name: "Reanudar envío de guías" });
  await resume.click();
  await expect(alert).toContainText("No hay conexión");
  const resumed = page.waitForResponse((one) => one.url().endsWith("/guides/resume") && one.ok());
  await resume.click();
  await resumed;
  // The login is still wrong, so it does not say that it works.
  await expect(alert).toContainText("Se volvió a pausar: SUNAT sigue sin aceptar tu usuario SOL o tus credenciales");

  await tenant.signInAt([shop.center.id], "warehouse");
  await page.goto("/sales/attention");
  await expect(alert).toContainText("Avisa al dueño del negocio");
  await expect(alert).toHaveCount(1);
  await expect(resume).toHaveCount(0);
});

/** Only some minutes after it was issued is it announced, so the panel gets that answer simulated. */
test("without the credentials of guides it says so, and does not promise to send them", async ({ page, tenant }) => {
  const { shop, issue } = await setUp(tenant);
  const id = await issue("unavailable");
  await page.route("**/api/v1/sunat-attention?*", async (route) => {
    const response = await route.fetch();
    const today = toLimaDateString(new Date());
    const row = { id, branchId: shop.center.id, series: "T001", number: 1, issueDate: today, lastDay: today };
    const more = { recipientName: "Constructora Peñón S.A.", movesStock: true, status: "pending", issues: [] };
    const guides = { sending: "not_ready", total: 1, first: [{ ...row, ...more }] };
    await route.fulfill({ response, json: { ...(await response.json()), guides } });
  });
  await page.goto("/sales/attention");
  const guides = page.getByRole("region", { name: "1 guía por revisar" });
  await expect(guides).toContainText("Vence hoy");
  await expect(guides).toContainText("Seguirá cuando la conexión para enviar guías esté lista.");
  await expect(guides.getByRole("button")).toHaveCount(0);
  await guides.getByRole("link", { name: "Revisa tus credenciales de guías" }).click();
  await expect(page).toHaveURL("/settings/sunat");
});
