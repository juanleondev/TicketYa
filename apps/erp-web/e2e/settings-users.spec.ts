import { mergeTests } from "@playwright/test";
import { test as ticketyaTest } from "../../erp-api/e2e/ticketya";
import { DEV_SESSION_COOKIE, encodeDevSession } from "../src/lib/dev-session";
import { COMPANY, expect, test as webTest } from "./helpers";

/** People of a real business in TicketYa, and the browser signed in to the ERP as its owner. */
const test = mergeTests(ticketyaTest, webTest).extend<{ team: Team }>({
  team: async ({ newBusiness, newMember, context, request, baseURL }, use) => {
    const business = await newBusiness();
    const { tenantId, owner } = business;
    const session = encodeDevSession({
      tenantId,
      user: { id: owner.id, name: "Rosa Peña" },
      roles: ["owner"],
      branches: "all",
    });
    await context.addCookies([{ name: DEV_SESSION_COOKIE, value: session, url: baseURL }]);
    const send = async (method: "GET" | "POST" | "PUT", path: string, data?: object) => {
      const response = await request.fetch(`http://127.0.0.1:8788/api/v1/${path}`, {
        method,
        data,
        headers: { "x-erp-dev-session": session },
      });
      expect(response.ok()).toBe(true);
      return response.json();
    };
    await send("POST", "company", COMPANY);
    await send("POST", "branches", { name: "Norte", establishmentCode: "0001" });
    const member = await newMember(business);
    await use({
      memberId: member.id,
      access: async () => {
        const { users } = await send("GET", "users");
        const { roles, branches } = users.find(({ id }: { id: string }) => id === member.id);
        return { roles, branches };
      },
      give: (data) => send("PUT", `users/${member.id}/roles`, data),
      branches: (await send("GET", "branches")).branches.map(({ id }: { id: string }) => id),
    });
  },
});

interface Team {
  memberId: string;
  /** What the API has for the member. */
  access: () => Promise<{ roles: string[]; branches: "all" | string[] }>;
  give: (data: { roles: string[]; branches: "all" | string[] }) => Promise<unknown>;
  branches: string[];
}

test("the owner gives, changes and takes away access", async ({ page, team }) => {
  await page.goto("/settings");
  await page.getByRole("link", { name: /^Usuarios/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Usuarios" })).toBeVisible();
  const row = page.getByRole("listitem", { name: "Luis Soto" });
  await expect(row).toContainText("Sin acceso al ERP");
  // The owner of the business cannot be changed.
  const owner = page.getByRole("listitem", { name: "Rosa Peña" });
  await expect(owner).toContainText("Dueño del negocio");
  await expect(owner.getByRole("button")).toHaveCount(0);

  await row.getByRole("button", { name: "Dar acceso a Luis Soto" }).click();
  const dialog = page.getByRole("dialog", { name: "Acceso de Luis Soto" });
  await dialog.getByRole("button", { name: "Dar acceso" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Elige al menos un rol.");
  // Only sales and warehouse need a branch.
  await dialog.getByRole("checkbox", { name: /^Contador/ }).check();
  await expect(dialog.getByRole("group", { name: "En qué sucursales" })).toHaveCount(0);
  await dialog.getByRole("checkbox", { name: /^Contador/ }).uncheck();
  await dialog.getByRole("checkbox", { name: /^Ventas/ }).check();
  await dialog.getByRole("button", { name: "Dar acceso" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Elige al menos una sucursal, o todas.");
  await dialog.getByRole("checkbox", { name: "Norte" }).check();
  await dialog.getByRole("button", { name: "Dar acceso" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toContainText("Ventas");
  await expect(row).toContainText("Norte");
  expect(await team.access()).toEqual({ roles: ["sales"], branches: [team.branches[1]] });

  await row.getByRole("button", { name: "Cambiar el acceso de Luis Soto" }).click();
  await expect(dialog.getByRole("checkbox", { name: "Norte" })).toBeChecked();
  await dialog.getByRole("radio", { name: /^Todas/ }).check();
  await dialog.getByRole("button", { name: "Guardar acceso" }).click();
  await expect(row).toContainText("Todas las sucursales");
  expect(await team.access()).toEqual({ roles: ["sales"], branches: "all" });

  await row.getByRole("button", { name: "Quitar el acceso de Luis Soto" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Quitar acceso" }).click();
  await expect(row).toContainText("Sin acceso al ERP");
  expect(await team.access()).toEqual({ roles: [], branches: [] });

  // The history says it with names.
  await page.goto("/settings/audit-log");
  const created = page.getByRole("row").filter({ hasText: "Registró · Acceso de usuario" });
  await expect(created).toContainText("Roles: Ventas;");
  await expect(created).toContainText("Sucursales: Norte");
  await expect(page.getByRole("row").filter({ hasText: "Cambió · Acceso de usuario" })).toContainText(
    "Sucursales: Norte → Todas",
  );
});

test("a refusal is shown and keeps what was chosen", async ({ page, team }) => {
  await page.goto("/settings/users");
  await page.getByRole("button", { name: "Dar acceso a Luis Soto" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: /^Almacén/ }).check();
  await dialog.getByRole("checkbox", { name: "Norte" }).check();
  await page.route("**/api/v1/users/*/roles", (route) => route.abort());
  await dialog.getByRole("button", { name: "Dar acceso" }).click();
  await expect(dialog.getByRole("alert")).toContainText("No hay conexión con el servidor.");
  await expect(dialog.getByRole("checkbox", { name: /^Almacén/ })).toBeChecked();
  await page.unroute("**/api/v1/users/*/roles");
  await dialog.getByRole("button", { name: "Dar acceso" }).click();
  await expect(page.getByRole("listitem", { name: "Luis Soto" })).toContainText("Norte");
  expect(await team.access()).toEqual({ roles: ["warehouse"], branches: [team.branches[1]] });
});

test("saves the branches on the screen, even if someone else changed them meanwhile", async ({ page, team }) => {
  const [, north] = team.branches;
  await team.give({ roles: ["sales"], branches: [north ?? ""] });
  await page.goto("/settings/users");
  await page.getByRole("button", { name: "Cambiar el acceso de Luis Soto" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("checkbox", { name: "Norte" })).toBeChecked();
  await team.give({ roles: [], branches: [] });
  await dialog.getByRole("checkbox", { name: /^Almacén/ }).check();
  await dialog.getByRole("button", { name: "Guardar acceso" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await team.access()).toEqual({ roles: ["sales", "warehouse"], branches: [north] });
});

test("nothing can be changed while it saves, so nothing is lost", async ({ page, team }) => {
  await page.goto("/settings/users");
  await page.getByRole("button", { name: "Dar acceso a Luis Soto" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: /^Ventas/ }).check();
  await dialog.getByRole("radio", { name: /^Todas/ }).check();
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route("**/api/v1/users/*/roles", async (route) => {
    await held;
    await route.continue();
  });
  await dialog.getByRole("button", { name: "Dar acceso" }).click();
  await expect(dialog.getByRole("checkbox", { name: /^Dueño/ })).toBeDisabled();
  await expect(dialog.getByRole("radio", { name: /^Solo algunas/ })).toBeDisabled();
  answer();
  await expect(dialog).toHaveCount(0);
  expect(await team.access()).toEqual({ roles: ["sales"], branches: "all" });
});

test("someone with a role and no branch stands out", async ({ page, team }) => {
  await team.give({ roles: ["sales"], branches: [] });
  await page.goto("/settings/users");
  const row = page.getByRole("listitem", { name: "Luis Soto" });
  await expect(row).toContainText("Sin sucursal");
  // Their roles cannot be saved again without choosing one.
  await row.getByRole("button", { name: "Cambiar el acceso de Luis Soto" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Guardar acceso" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText("Elige al menos una sucursal, o todas.");
});

test("only owners open it, and only with a company", async ({ page, tenant }) => {
  await page.goto("/settings/users");
  await expect(page.getByText("Primero registra tu empresa")).toBeVisible();
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await tenant.signIn("sales");
  await page.goto("/settings/users");
  await expect(page.getByText("Solo para dueños")).toBeVisible();
  await page.goto("/settings");
  await expect(page.getByRole("link", { name: /^Empresa/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Usuarios/ })).toHaveCount(0);
});
