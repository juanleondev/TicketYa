import { randomUUID } from "node:crypto";
import type { APIResponse } from "@playwright/test";
import { test as base, expect } from "@playwright/test";
import { DEV_SESSION_HEADER } from "@ticketya/erp-api/session";
import { ticketyaSql } from "../../erp-api/e2e/ticketya";
import { encodeDevSession } from "../src/lib/dev-session";

// Catálogo in the admin panel of TicketYa, with the real ERP. The rules are tested in apps/api.

const TICKETYA = "http://localhost:3000";
const ERP_API = "http://127.0.0.1:8788/api/v1";

async function answer(response: APIResponse) {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

const test = base.extend<{ agent: { send: (prices: Record<string, number>) => Promise<void> } }>({
  /** An owner signed in, whose products come from the agent, with others in the ERP. */
  agent: async ({ context, request }, use, info) => {
    const post = async (path: string, data: object) =>
      answer(await context.request.post(`${TICKETYA}/api/${path}`, { data, headers: { Origin: TICKETYA } }));
    const { user } = await post("auth/sign-up/email", {
      name: "Rosa Peña",
      email: `${randomUUID()}@example.com`,
      password: "correct-horse-battery",
    });
    const { id: tenantId } = await post("auth/organization/create", { name: "Ferretería Prueba", slug: randomUUID() });
    await post("v1/admin/onboarding", { businessName: "Ferretería Prueba" });
    const sql = `UPDATE tenant_settings SET erp_enabled_at = unixepoch() * 1000 WHERE tenant_id = '${tenantId}'`;
    await ticketyaSql(info.config, sql);

    const session = encodeDevSession({ tenantId, user, roles: ["owner"], branches: "all" });
    const headers = { [DEV_SESSION_HEADER]: session };
    const erp = async (path: string, data: object) =>
      answer(
        await request.post(`${ERP_API}/${path}`, { data, headers: { ...headers, "Idempotency-Key": randomUUID() } }),
      );
    await erp("company", { ruc: "20999999991", legalName: "Ferretería Prueba S.A.C." });
    const { units } = await answer(await request.get(`${ERP_API}/units`, { headers }));
    const unitId = units.find((unit: { sunatCode: string }) => unit.sunatCode === "NIU").id;
    await erp("products", { name: "Martillo del ERP", unitId, listPrice: "99.00" });

    const created = await post("v1/admin/connectors", { type: "sqlserver_agent", name: "Tienda principal" });
    const send = async (prices: Record<string, number>) => {
      const products = Object.entries(prices).map(([name, price]) => ({ externalId: name, name, price }));
      const batch = { mode: "full", runId: randomUUID(), index: 0, final: true, totalBatches: 1, products };
      const options = { data: batch, headers: { Authorization: `Bearer ${created.agentToken}` } };
      await answer(await request.post(`${TICKETYA}/api/v1/connectors/${created.connector.id}/ingest`, options));
      const sent = async () => {
        const { connectors } = await answer(await context.request.get(`${TICKETYA}/api/v1/admin/connectors`));
        return connectors.find(({ id }: { id: string }) => id === created.connector.id).lastRun?.status;
      };
      await expect.poll(sent).toBe("succeeded");
    };
    await use({ send });
  },
});

test("goes to the ERP and back to the SQL Server agent, with the products it had", async ({ page, agent }) => {
  await agent.send({ "Martillo del agente": 2500, "Clavos del agente": 300 });
  await page.goto(`${TICKETYA}/admin/catalog`);
  const card = (name: string) => page.locator('[data-slot="card"]').filter({ hasText: name });
  const agentCard = card("Tienda principal");
  await expect(agentCard).toContainText("2 recibidos");
  await expect(agentCard.getByRole("button", { name: "Volver a usar" })).toHaveCount(0);

  await page.getByRole("button", { name: "Usar el catálogo del ERP" }).click();
  await page.getByRole("button", { name: "Usar el ERP" }).click();
  await expect(card("Los productos y los precios de venta vienen del ERP.")).toContainText("Correcta");
  await expect(agentCard).toContainText("Pausado");
  const products = async (...names: string[]) => {
    await page.getByRole("tab", { name: "Productos" }).click();
    for (const name of ["Martillo del agente", "Clavos del agente", "Martillo del ERP"]) {
      await expect(page.getByText(name)).toHaveCount(names.includes(name) ? 1 : 0);
    }
    await page.getByRole("tab", { name: "Conectores" }).click();
  };
  await products("Martillo del ERP");

  await agentCard.getByRole("button", { name: "Volver a usar" }).click();
  const dialog = page.getByRole("dialog", { name: "Volver a usar Tienda principal" });
  await expect(dialog).toContainText("con sus precios del");
  await expect(dialog).toContainText("En el ERP no se borra nada");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(agentCard).toContainText("Pausado");

  // A failure says so and changes nothing.
  await agentCard.getByRole("button", { name: "Volver a usar" }).click();
  await page.route("**/resume", (route) => route.abort());
  await dialog.getByRole("button", { name: "Volver a usar" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await page.unroute("**/resume");
  await dialog.getByRole("button", { name: "Volver a usar" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(agentCard).toContainText("2 actualizados · 1 eliminados");
  await expect(agentCard).not.toContainText("Pausado");
  await expect(page.getByRole("button", { name: "Usar el catálogo del ERP" })).toBeVisible();
  await products("Martillo del agente", "Clavos del agente");
});
