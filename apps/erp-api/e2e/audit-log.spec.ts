import { createCompany, expect, test } from "./helpers";

const PATH = "/api/v1/audit-log";

test("says who changed what, with the values before and after", async ({ newClient }) => {
  const { owner, company } = await createCompany(newClient);
  await owner.patch("/api/v1/company", { data: { ruc: "20999999992" } });
  const body = await (await owner.get(`${PATH}?entity=company`)).json();
  expect(body).toMatchObject({ page: 1, pageSize: 50, total: 2 });
  expect(body.entries).toMatchObject([
    {
      userId: "user-owner",
      action: "company.updated",
      entity: "company",
      entityId: company.id,
      before: { ruc: "20999999991" },
      after: { ruc: "20999999992" },
    },
    { action: "company.created", before: null, after: { ruc: "20999999991" } },
  ]);
});

test("filters and pages", async ({ newClient }) => {
  const { owner, company } = await createCompany(newClient);
  await owner.patch("/api/v1/company", { data: { legalName: "Otra" } });
  const list = async (query: string) => (await owner.get(`${PATH}?${query}`)).json();
  expect((await list(`entity=company&entityId=${company.id}`)).total).toBe(2);
  expect((await list("entity=product")).total).toBe(0);
  const second = await list("entity=company&page=2&pageSize=1");
  expect(second.entries.map((entry: { action: string }) => entry.action)).toEqual(["company.created"]);
  expect((await owner.get(`${PATH}?pageSize=1000`)).status()).toBe(400);
});

test("only the owner of the tenant sees it", async ({ newClient }) => {
  const { tenantId } = await createCompany(newClient);
  for (const role of ["sales", "warehouse", "accountant"] as const) {
    expect((await (await newClient(tenantId, role)).get(PATH)).status()).toBe(403);
  }
  const other = await createCompany(newClient);
  expect((await (await other.owner.get(`${PATH}?entity=company`)).json()).total).toBe(1);
});
