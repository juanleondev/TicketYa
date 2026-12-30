import { type APIRequestContext, createCompany, createTwoBranches, errorOf, expect, test } from "./helpers";

/** Series stand for everything kept per branch: they use the same helper. */
const PATH = "/api/v1/document-series";

interface Series {
  id: string;
  branchId: string;
}

const list = async (client: APIRequestContext, query = ""): Promise<Series[]> => {
  const response = await client.get(`${PATH}?${query}`);
  expect(response.status()).toBe(200);
  return (await response.json()).series;
};

const NO_BRANCH = [403, "Todavía no tienes una sucursal asignada. Pídesela al dueño del negocio."];
const OTHER_BRANCH = [403, "No tienes acceso a esta sucursal."];

test("someone of a branch only reads that one, even if they ask for another", async ({
  newClient,
  newBranchClient,
}) => {
  const { tenantId, owner, main, north } = await createTwoBranches(newClient);
  const ofMain = await list(owner, `branchId=${main.id}`);
  for (const role of ["sales", "warehouse"] as const) {
    const client = await newBranchClient(tenantId, [main.id], role);
    expect(await list(client)).toEqual(ofMain);
    expect(await list(client, "includeInactive=true")).toEqual(ofMain);
    expect(await list(client, `branchId=${main.id}`)).toEqual(ofMain);
    expect(await list(client, `branchId=${main.id.toUpperCase()}`)).toEqual(ofMain);
    expect(await errorOf(await client.get(`${PATH}?branchId=${north.id}`))).toEqual(OTHER_BRANCH);
  }
  // Nor one of another company, which looks the same as one that does not exist.
  const other = await createTwoBranches(newClient);
  const client = await newBranchClient(tenantId, [main.id], "sales");
  expect(await errorOf(await client.get(`${PATH}?branchId=${other.main.id}`))).toEqual(OTHER_BRANCH);
  // Not even if the access said so by mistake.
  const wrong = await newBranchClient(tenantId, [other.main.id], "sales");
  expect(await list(wrong)).toEqual([]);
});

test("all the branches together are the sum of each one", async ({ newClient, newBranchClient }) => {
  const { tenantId, owner, main, north } = await createTwoBranches(newClient);
  expect((await owner.post("/api/v1/branches", { data: { name: "Sur", establishmentCode: "0002" } })).status()).toBe(
    201,
  );
  const each = await Promise.all([main, north].map(({ id }) => list(owner, `branchId=${id}`)));
  const all = await list(owner);
  expect(all).toHaveLength(15);
  expect(await list(await newBranchClient(tenantId, [main.id, north.id], "sales"))).toEqual(each.flat());
  // An accountant reads all of them, whatever they were given.
  expect(await list(await newBranchClient(tenantId, [], "accountant"))).toEqual(all);
  expect(await list(await newBranchClient(tenantId, [main.id], "sales", "accountant"))).toEqual(all);
});

test("a role without a branch gets a clear refusal, and still uses what the company shares", async ({
  newClient,
  newBranchClient,
}) => {
  const { tenantId } = await createCompany(newClient);
  const client = await newBranchClient(tenantId, [], "sales", "warehouse");
  expect(await errorOf(await client.get(PATH))).toEqual(NO_BRANCH);
  for (const path of ["me", "company", "branches", "warehouses", "units"]) {
    expect((await client.get(`/api/v1/${path}`)).status()).toBe(200);
  }
});
