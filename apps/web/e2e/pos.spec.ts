import { expect, test } from "@playwright/test";

test("seller can add a free-text item and see the total", async ({ page }) => {
  await page.goto("/pos");
  await page.getByLabel("Buscar producto").fill("Pieza sin registrar");
  await page.getByLabel("Precio del ítem libre").fill("12.50");
  await page.getByRole("button", { name: "Agregar" }).click();

  await expect(page.getByText("Ítem libre")).toBeVisible();
  await expect(page.getByText("S/ 12.50")).toHaveCount(2);
});
