import { expect, test } from "@playwright/test";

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
