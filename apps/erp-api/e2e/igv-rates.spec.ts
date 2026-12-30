import { randomUUID } from "node:crypto";
import { toLimaDateString } from "@ticketya/shared";
import { createCompany, errorOf, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/igv-rates";
const day = (offset: number) => toLimaDateString(Date.now() + offset * 86_400_000);

test("a rate applies from its date, and can be removed until then", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const list = async () => (await owner.get(PATH)).json();
  const { current: initial } = await list();

  const created = await owner.post(PATH, { data: { validFrom: day(30), percentage: "19.5" } });
  expect(created.status()).toBe(201);
  const { rate: future } = await created.json();
  expect(future).toEqual({ id: expect.any(String), validFrom: day(30), percentage: "19.50" });
  expect(await list()).toEqual({ current: initial, rates: [future, initial] });

  const { rate: today } = await (await owner.post(PATH, { data: { validFrom: day(0), percentage: "10" } })).json();
  expect(await list()).toEqual({ current: today, rates: [future, today, initial] });

  for (const { id } of [today, future]) expect((await owner.delete(`${PATH}/${id}`)).status()).toBe(200);
  expect((await owner.delete(`${PATH}/${future.id}`)).status()).toBe(404);
  expect(await list()).toEqual({ current: initial, rates: [initial] });
  expect(await errorOf(await owner.delete(`${PATH}/${initial.id}`))).toEqual([
    409,
    "Esta tasa ya se usó en días anteriores.",
  ]);
  // A removed date can be used again.
  expect((await owner.post(PATH, { data: { validFrom: day(30), percentage: "18" } })).status()).toBe(201);
});

test("rejects invalid data, past dates and repeated dates", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const bad = [
    { validFrom: "2027-02-30", percentage: "18" },
    { validFrom: day(1), percentage: 18 },
    { validFrom: day(1), percentage: "-1" },
    { validFrom: day(1), percentage: "100" },
    { validFrom: day(1), percentage: "18.001" },
    { validFrom: day(-1), percentage: "18" },
  ];
  for (const data of bad) expect((await owner.post(PATH, { data })).status()).toBe(400);
  expect((await owner.delete(`${PATH}/x`)).status()).toBe(400);
  const statuses = await Promise.all(
    ["17", "18", "19"].map(async (percentage) =>
      (await owner.post(PATH, { data: { validFrom: day(5), percentage } })).status(),
    ),
  );
  expect(statuses.sort()).toEqual([201, 409, 409]);
  const stranger = await newClient(newTenantId(), "owner");
  expect((await stranger.post(PATH, { data: { validFrom: day(1), percentage: "18" } })).status()).toBe(409);
});

test("only the owner of the tenant writes; every role reads", async ({ newClient }) => {
  const { owner, tenantId } = await createCompany(newClient);
  const data = { validFrom: day(1), percentage: "18" };
  const { rate } = await (await owner.post(PATH, { data })).json();
  for (const role of ["sales", "warehouse", "accountant"] as const) {
    const client = await newClient(tenantId, role);
    expect((await client.post(PATH, { data })).status()).toBe(403);
    expect((await client.delete(`${PATH}/${rate.id}`)).status()).toBe(403);
    expect((await (await client.get(PATH)).json()).rates).toHaveLength(2);
  }
  const other = await createCompany(newClient);
  expect((await other.owner.delete(`${PATH}/${rate.id}`)).status()).toBe(404);
  expect((await (await other.owner.get(PATH)).json()).rates).toHaveLength(1);
  expect((await (await owner.get(PATH)).json()).rates).toHaveLength(2);
});

test("a repeated request creates one rate", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const request = {
    headers: { "Idempotency-Key": randomUUID() },
    data: { validFrom: day(1), percentage: "18" },
  };
  const [first, second] = [await owner.post(PATH, request), await owner.post(PATH, request)];
  expect(second.status()).toBe(201);
  expect(await second.text()).toBe(await first.text());
});
