import { expect, test } from "@playwright/test";
import { printCalls, setupDevice } from "./helpers";

test("an unregistered device is told to ask an admin to activate it", async ({ page }) => {
  await page.goto("/pos");
  await expect(
    page.getByRole("heading", { level: 1, name: "Este dispositivo no está registrado como caja" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Ir a Cajas" })).toHaveAttribute("href", "/admin/registers");
});

test("the admin panel sends visitors without a session to the login page", async ({ page }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("button", { name: "Ingresar" })).toBeVisible();
});

test("a browser with the previous local database upgrades it without losing pending notes", async ({ page }) => {
  // A same-origin page without the app, so nothing opens the database before it is seeded.
  await page.goto("/manifest.webmanifest");
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        indexedDB.deleteDatabase("ticketya");
        // Dexie `version(3)` is IndexedDB version 30; same stores and indexes as `LocalDb` declares.
        const request = indexedDB.open("ticketya", 30);
        request.onupgradeneeded = () => {
          const db = request.result;
          const products = db.createObjectStore("products", { keyPath: "id" });
          for (const index of ["version", "barcode", "sku"]) products.createIndex(index, index);
          const saleNotes = db.createObjectStore("saleNotes", { keyPath: "id" });
          saleNotes.createIndex("[series+number]", ["series", "number"], { unique: true });
          saleNotes.createIndex("issuedAt", "issuedAt");
          saleNotes.createIndex("syncStatus", "syncStatus");
          db.createObjectStore("outbox", { keyPath: "seq", autoIncrement: true }).createIndex("entityId", "entityId");
          db.createObjectStore("meta", { keyPath: "key" });
          db.createObjectStore("sellers", { keyPath: "id" });
          db.createObjectStore("paymentMethods", { keyPath: "id" }).createIndex("sortOrder", "sortOrder");
          db.createObjectStore("vouchers", { keyPath: "id" }).createIndex("createdAt", "createdAt");
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(["saleNotes", "outbox"], "readwrite");
          tx.objectStore("saleNotes").add({
            id: "0190a1b2-0000-7000-8000-000000000001",
            series: "NV01",
            number: 7,
            registerId: "register-old",
            issuedAt: "2026-12-02T15:00:00.000Z",
            syncStatus: "pending",
            payments: [],
          });
          tx.objectStore("outbox").add({
            type: "sale_note.push",
            entityId: "0190a1b2-0000-7000-8000-000000000001",
            createdAt: "2026-12-02T15:00:00.000Z",
            attempts: 0,
          });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );

  // Opening the POS opens the database with the current schema.
  await page.goto("/pos");
  await expect(
    page.getByRole("heading", { level: 1, name: "Este dispositivo no está registrado como caja" }),
  ).toBeVisible();

  const upgraded = await page.evaluate(
    () =>
      new Promise<{ version: number; stores: string[]; note: unknown; outbox: unknown[] }>((resolve, reject) => {
        const request = indexedDB.open("ticketya");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(["saleNotes", "outbox"], "readonly");
          const note = tx.objectStore("saleNotes").get("0190a1b2-0000-7000-8000-000000000001");
          const outbox = tx.objectStore("outbox").getAll();
          tx.oncomplete = () => {
            resolve({
              version: db.version,
              stores: [...db.objectStoreNames],
              note: note.result,
              outbox: outbox.result,
            });
            db.close();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  expect(upgraded.version).toBe(40);
  expect(upgraded.stores).toContain("cashMovements");
  expect(upgraded.stores).toContain("vouchers");
  expect(upgraded.note).toMatchObject({ number: 7, syncStatus: "pending" });
  expect(upgraded.outbox).toEqual([expect.objectContaining({ seq: 1, type: "sale_note.push" })]);
});

test("a loan recorded offline syncs and is paid back in two parts", async ({ page, context }) => {
  await setupDevice(page, "Rosa Seller");

  // Open Caja while online: `next dev` cannot load another route offline.
  await page.getByRole("navigation", { name: "Caja" }).getByRole("link", { name: "Caja" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Movimientos de caja" })).toBeVisible();
  await expect(page.getByText("No hay préstamos pendientes.")).toBeVisible();

  await context.setOffline(true);
  await expect(page.getByText("Sin conexión", { exact: true })).toBeVisible();

  // Loan of S/ 100.00 while offline.
  await page.getByRole("button", { name: "Registrar movimiento" }).click();
  const dialog = page.getByRole("dialog", { name: "Movimiento de caja" });
  await expect(dialog.getByRole("button", { name: "Salida", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("button", { name: "Préstamo", exact: true })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: /100\.00/ }).click();
  await expect(dialog.getByLabel("Monto")).toHaveValue("100.00");
  await dialog.getByLabel("¿A quién se le presta?").fill("Carlos");
  await dialog.getByLabel("Nota (opcional)").fill("Back on Friday");
  await dialog.getByRole("button", { name: "Registrar salida" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/^Salida de S\/\s100\.00 registrada$/)).toBeVisible();

  const moves = page.getByRole("list", { name: "Movimientos" });
  const loanRow = moves.getByRole("listitem").filter({ hasText: "Back on Friday" });
  await expect(loanRow).toContainText("Pendiente de envío");
  await expect(loanRow).toContainText("Por cobrar");
  await expect(page.getByText("1 movimiento pendiente")).toBeVisible();
  const loans = page.getByRole("list", { name: "Préstamos por cobrar" });
  await expect(loans.getByRole("listitem")).toContainText(/Carlos debe S\/\s100\.00/);

  // The voucher prints offline, with a signature line for the borrower.
  await loanRow.getByRole("button", { name: "Imprimir comprobante" }).click();
  await expect.poll(() => printCalls(page)).toBe(1);
  const printArea = page.locator(".pos-print-area");
  await expect(printArea).toContainText("SALIDA DE CAJA");
  await expect(printArea).toContainText("Recibí conforme");

  // The `online` event triggers a sync that pushes the loan.
  await context.setOffline(false);
  await expect(page.getByText("En línea", { exact: true })).toBeVisible();
  await expect(loanRow).toContainText("Enviado", { timeout: 30_000 });
  await expect(page.getByText("1 movimiento pendiente")).toBeHidden();

  // Partial repayment, prefilled from the loan; it cannot exceed what is owed.
  await loans.getByRole("button", { name: "Registrar devolución" }).click();
  await expect(dialog.getByRole("button", { name: "Ingreso", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByLabel("Monto")).toHaveValue("100.00");
  await expect(dialog.getByLabel("¿Quién devuelve?")).toHaveValue("Carlos");
  await dialog.getByLabel("Monto").fill("150");
  await dialog.getByRole("button", { name: "Registrar ingreso" }).click();
  await expect(dialog.getByRole("alert")).toContainText("La devolución supera lo que se debe");
  await dialog.getByLabel("Monto").fill("40");
  await dialog.getByRole("button", { name: "Registrar ingreso" }).click();
  await expect(dialog).toBeHidden();
  await expect(loans.getByRole("listitem")).toContainText(/Carlos debe S\/\s60\.00/);

  const repayments = moves.getByRole("listitem").filter({ hasText: "Devolución de préstamo" });
  await expect(repayments).toHaveCount(1);
  await expect(repayments.first()).toContainText("Enviado", { timeout: 30_000 });

  // Full repayment closes the loan.
  await loans.getByRole("button", { name: "Registrar devolución" }).click();
  await expect(dialog.getByLabel("Monto")).toHaveValue("60.00");
  await dialog.getByRole("button", { name: "Registrar ingreso" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("No hay préstamos pendientes.")).toBeVisible();
  await expect(loanRow).toContainText("Devuelto");
  await expect(repayments).toHaveCount(2);
  await expect(repayments.first()).toContainText("Enviado", { timeout: 30_000 });

  // S/ 100.00 went out and came back: no sales, so nothing is expected in the drawer.
  const summary = page.getByRole("region", { name: "Caja de hoy" });
  await expect(summary).toContainText(/Ingresos\+ S\/\s100\.00/);
  await expect(summary).toContainText(/Salidas− S\/\s100\.00/);
  await expect(summary).toContainText(/Efectivo esperadoS\/\s0\.00/);
});
