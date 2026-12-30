import { expect, type Page, test } from "@playwright/test";
import { addFreeItem, expectNoteSynced, openPayment, SELLER_PIN, setupDevice } from "./helpers";

const openTab = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Caja" }).getByRole("link", { name, exact: true }).click();

/** The API refuses what the register sends, as it did with what went out with the token of another one. */
async function refuse(page: Page, path: "sale-notes" | "cash-movements", reason: string) {
  await page.route(`**/api/v1/pos/${path}`, (route) => {
    const records: { id: string }[] = Object.values(route.request().postDataJSON())[0] as { id: string }[];
    return route.fulfill({ json: { accepted: [], rejected: records.map(({ id }) => ({ id, reason })) } });
  });
}

async function enterPin(page: Page) {
  for (const digit of SELLER_PIN) await page.getByRole("button", { name: digit, exact: true }).click();
  await page.getByRole("button", { name: "Ingresar" }).click();
}

test("what the server refused is sent again only when a person confirms it", async ({ page }) => {
  await setupDevice(page, "Rosa Seller");
  await refuse(page, "sale-notes", "La nota no pertenece a esta caja.");
  await refuse(page, "cash-movements", "El movimiento no pertenece a esta caja.");
  await addFreeItem(page, "Brass hinge", "12.00");
  const payment = await openPayment(page);
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  // With the keyboard: on a tablet a notice can cover the link.
  await page.getByRole("link", { name: "1 nota rechazada" }).press("Enter");
  const note = page.getByRole("main").getByRole("listitem").filter({ hasText: "NV01-00000001" });
  await expect(note).toContainText("La nota no pertenece a esta caja.");

  await openTab(page, "Caja");
  await page.getByRole("button", { name: "Registrar movimiento" }).click();
  const form = page.getByRole("dialog", { name: "Movimiento de caja" });
  await form.getByRole("button", { name: /100\.00/ }).click();
  await form.getByLabel("¿A quién se le presta?").fill("Carlos");
  await form.getByRole("button", { name: "Registrar salida" }).click();
  const loan = page.getByRole("list", { name: "Movimientos" }).getByRole("listitem");
  await expect(loan).toContainText("Rechazado");

  // The server would take them now, but nothing goes out by itself, nor after a new sync or a reload.
  await page.unroute("**/api/v1/pos/sale-notes");
  await page.unroute("**/api/v1/pos/cash-movements");
  await expect(page.getByRole("button", { name: "Sincronizar ahora" })).toBeEnabled();
  const synced = page.waitForResponse(/\/api\/v1\/pos\/bootstrap\b/);
  await page.reload();
  await enterPin(page);
  await synced;
  await expect(loan).toContainText("Rechazado");

  await loan.getByRole("button", { name: "Volver a enviar" }).click();
  const confirm = page.getByRole("dialog", { name: "Volver a enviar este movimiento" });
  await expect(confirm).toContainText("revise en el panel que nadie lo haya registrado de nuevo.");
  await confirm.getByRole("button", { name: "Cancelar" }).click();
  await expect(loan).toContainText("Rechazado");
  await loan.getByRole("button", { name: "Volver a enviar" }).click();
  await confirm.getByRole("button", { name: "Ya revisé, volver a enviar" }).click();
  await expect(loan).toContainText("Enviado", { timeout: 30_000 });

  await openTab(page, "Historial");
  await expect(note).toContainText("Rechazada");
  // Only a seller who entered the PIN.
  await page.getByRole("button", { name: "Cambiar vendedor" }).click();
  await expect(note).toContainText("ingresa tu PIN en Vender");
  await expect(note.getByRole("button", { name: "Volver a enviar" })).toBeHidden();
  await openTab(page, "Vender");
  await enterPin(page);
  await openTab(page, "Historial");
  await note.getByRole("button", { name: "Volver a enviar" }).click();
  const confirmNote = page.getByRole("dialog", { name: "Volver a enviar esta nota" });
  await expect(confirmNote).toContainText("NV01-00000001 · S/ 12.00");
  await confirmNote.getByRole("button", { name: "Ya revisé, volver a enviar" }).click();
  await expectNoteSynced(page, "NV01-00000001");
  await expect(note.getByRole("button", { name: "Volver a enviar" })).toBeHidden();
  await page.goto("/admin");
  await expect(page.getByRole("row", { name: /NV01-00000001/ })).toHaveCount(1);
});

test("a loan goes before its repayment, and what is of another register says so", async ({ page }) => {
  await setupDevice(page, "Rosa Seller");
  await refuse(page, "cash-movements", "El movimiento no pertenece a esta caja.");
  await openTab(page, "Caja");
  await page.getByRole("button", { name: "Registrar movimiento" }).click();
  const form = page.getByRole("dialog", { name: "Movimiento de caja" });
  await form.getByRole("button", { name: /100\.00/ }).click();
  await form.getByLabel("¿A quién se le presta?").fill("Carlos");
  await form.getByRole("button", { name: "Registrar salida" }).click();
  const moves = page.getByRole("list", { name: "Movimientos" }).getByRole("listitem");
  await expect(moves).toContainText("Rechazado");
  // The repayment as it was recorded before both were refused: a refused loan cannot be paid back on the screen.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("ticketya");
        open.onsuccess = () => {
          const store = open.result.transaction("cashMovements", "readwrite").objectStore("cashMovements");
          const all = store.getAll();
          all.onsuccess = () => {
            const [loan] = all.result;
            const id = crypto.randomUUID();
            const occurredAt = new Date(Date.parse(loan.occurredAt) + 1000).toISOString();
            const repayment = { direction: "in", reason: "loan_repayment", relatedMovementId: loan.id, occurredAt };
            store.put({ ...loan, ...repayment, id }).onsuccess = () => {
              open.result.close();
              resolve();
            };
          };
        };
        open.onerror = () => reject(open.error);
      }),
  );
  await page.unroute("**/api/v1/pos/cash-movements");
  await page.reload();
  await enterPin(page);
  await expect(moves).toHaveCount(2);
  const resend = async (index: number) => {
    await moves.nth(index).getByRole("button", { name: "Volver a enviar" }).click();
    await page.getByRole("button", { name: "Ya revisé, volver a enviar" }).click();
  };
  await resend(0);
  await expect(page.getByText("Primero vuelve a enviar el préstamo que se está devolviendo.")).toBeVisible();
  await expect(moves.nth(0)).toContainText("Rechazado");
  await resend(1);
  await expect(moves.nth(1)).toContainText("Enviado", { timeout: 30_000 });

  const { stores } = await (await page.request.get("/api/v1/admin/stores")).json();
  const data = { storeId: stores[0].id, name: "Caja 2", series: "NV02" };
  const headers = { Origin: "http://localhost:3000" };
  expect((await page.request.post("/api/v1/admin/registers", { data, headers })).status()).toBe(201);
  await page.goto("/admin/registers");
  const row = page.getByRole("row", { name: /NV02/ });
  await row.getByRole("button", { name: "Activar este dispositivo" }).click();
  await page.getByRole("button", { name: "Activar y abrir caja" }).click();
  await enterPin(page);
  await openTab(page, "Caja");
  await expect(moves.nth(0)).toContainText("Es de otra caja.");
  await expect(moves.nth(0).getByRole("button", { name: "Volver a enviar" })).toBeHidden();
});
