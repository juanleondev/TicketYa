import { expect, type Page, test } from "@playwright/test";
import { setupDevice } from "./helpers";

const PAGE_SIZE = 500;

/** Pages of invented products after the ones the register has. The second request fails when `cut`. */
async function serveCatalog(page: Page, { cut }: { cut: boolean }) {
  let requests = 0;
  await page.unroute("**/api/v1/pos/catalog*");
  await page.route("**/api/v1/pos/catalog*", (route) => {
    requests++;
    if (cut && requests > 1) return route.fulfill({ status: 500, json: { error: "Error interno" } });
    const cursor = Number(new URL(route.request().url()).searchParams.get("cursor"));
    const products = Array.from({ length: requests > 3 ? 0 : PAGE_SIZE }, (_, index) => {
      const version = cursor + index + 1;
      return {
        ...{ id: `test-${version}`, externalId: `test-${version}`, name: `Gasket ${version}`, price: 100, version },
        ...{ sku: `GSK-${version}`, barcode: null, alias: null, brand: null, category: null, unit: null },
        ...{ priceUsd: null, active: true, deleted: false },
      };
    });
    return route.fulfill({ json: { products, cursor: cursor + products.length, hasMore: cut || requests < 3 } });
  });
}

test("a catalog download that is cut keeps what arrived, and the next sync brings the rest", async ({ page }) => {
  await setupDevice(page, "Rosa Seller");
  const available = page.getByText(/productos disponibles sin conexión/);
  const count = async () =>
    Number((await available.textContent())?.match(/([\d.,\s]+) productos/)?.[1]?.replace(/\D/g, ""));
  const before = await count();
  const syncNow = page.getByRole("button", { name: "Sincronizar ahora" });

  await serveCatalog(page, { cut: true });
  // With the keyboard: on a tablet the notices of the set-up can cover the button.
  await syncNow.press("Enter");
  await expect.poll(count).toBe(before + PAGE_SIZE);
  await expect(page.getByTitle("Error interno").first()).toBeVisible();

  await serveCatalog(page, { cut: false });
  await expect(syncNow).toBeEnabled();
  await syncNow.press("Enter");
  await expect.poll(count).toBe(before + 4 * PAGE_SIZE);
  await page.getByRole("searchbox", { name: "Buscar producto" }).fill("GSK-");
  await expect(page.getByText(/^Gasket/).first()).toBeVisible();
});
