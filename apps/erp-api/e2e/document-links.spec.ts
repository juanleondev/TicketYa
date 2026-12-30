import { randomUUID } from "node:crypto";
import { type APIRequestContext, createTwoBranches, errorOf, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/sales-documents";
const PUBLIC = "/api/public-documents";
const OFF = [404, "Este enlace no existe o ya no funciona. Pide otro al negocio que te lo envió."];
const NOT_FOUND = [404, "Comprobante no encontrado."];
/** The limit is for each address, and the tests run at the same time from one. */
const group = () => randomUUID().slice(0, 4);
const from = (end = "1") => ({ headers: { "CF-Connecting-IP": `2001:db8:${group()}:${group()}::${end}` } });

async function setUp(newClient: Parameters<typeof createTwoBranches>[0]) {
  const tenant = await createTwoBranches(newClient);
  const { owner, main } = tenant;
  const created = await owner.post("/api/v1/parties", {
    data: {
      isCustomer: true,
      docType: "dni",
      docNumber: "45678912",
      name: "Rosa Quispe",
      paymentTermDays: 30,
      creditLimit: "1000",
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const customerId = (await created.json()).party.id;
  const issue = async (scenario = "accepted") => {
    const response = await owner.post(PATH, {
      headers: { "Idempotency-Key": randomUUID() },
      data: {
        branchId: main.id,
        type: "boleta",
        customerId,
        lines: [{ description: `Taladro [sunat:${scenario}]`, quantity: "1", unitPrice: "118" }],
        payment: { condition: "credit" },
      },
    });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).document.id as string;
  };
  const reaches = (id: string, status: string) =>
    expect
      .poll(async () => (await (await owner.get(`${PATH}/${id}`)).json()).document.status, { timeout: 20_000 })
      .toBe(status);
  return { ...tenant, issue, reaches };
}
const linkOf = async (client: APIRequestContext, id: string) => {
  const response = await client.get(`${PATH}/${id}/link`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).link;
};
const make = async (client: APIRequestContext, id: string) => {
  const response = await client.post(`${PATH}/${id}/link`);
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).link as { token: string; at: string };
};

test("a customer without an account gets what the paper says, and nothing else", async ({ newClient, request }) => {
  const { owner, issue, reaches } = await setUp(newClient);
  const id = await issue();
  await reaches(id, "accepted");
  expect(await linkOf(owner, id)).toBeNull();
  const link = await make(owner, id);
  expect(link.token).toMatch(/^[\w-]{43}$/);
  expect(await linkOf(owner, id)).toEqual(link);

  const response = await request.get(`${PUBLIC}/${link.token}`, from());
  expect(response.status(), await response.text()).toBe(200);
  expect(response.headers()).toMatchObject({
    "x-robots-tag": "noindex, nofollow",
    "referrer-policy": "no-referrer",
    "cache-control": "private, no-store",
  });
  const body = await response.json();
  expect(body).toEqual({
    accepted: true,
    hash: expect.stringMatching(/^\S{20,}$/),
    phone: null,
    hasLogo: false,
    document: {
      type: "boleta",
      series: "B001",
      number: 1,
      issuedAt: expect.any(String),
      issueDate: expect.any(String),
      issuer: expect.objectContaining({ ruc: "20999999991" }),
      customer: { docType: "dni", docNumber: "45678912", name: "Rosa Quispe", address: null },
      currency: "PEN",
      igvPercentage: expect.any(String),
      taxed: "100.00",
      exempt: "0.00",
      unaffected: "0.00",
      igv: "18.00",
      total: "118.00",
      lines: [
        {
          position: 1,
          code: null,
          description: "Taladro [sunat:accepted]",
          unitName: expect.any(String),
          quantity: "1.0000",
          unitPrice: expect.stringMatching(/^118\.0+$/),
          total: "118.00",
        },
      ],
      credits: null,
      payment: { condition: "credit", instalments: [{ amount: "118.00", dueDate: expect.any(String) }] },
    },
  });

  const xml = await request.get(`${PUBLIC}/${link.token}/xml`, from());
  expect(xml.status()).toBe(200);
  expect(xml.headers()["content-disposition"]).toMatch(/^attachment; filename="20999999991-03-B001-1\.xml"$/);
  expect(await xml.body()).toEqual(await (await owner.get(`${PATH}/${id}/sending/xml`)).body());
  expect((await request.get(`${PUBLIC}/${link.token}/logo`, from())).status()).toBe(404);
  // Only to read.
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    expect((await request.fetch(`${PUBLIC}/${link.token}`, { method, ...from() })).status()).toBe(404);
  }
});

test("the logo and the phone of the paper", async ({ newClient, request }) => {
  const { owner, main, issue } = await setUp(newClient);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const logo = await owner.put("/api/v1/company/logo", { data: { contentType: "image/png", data: png } });
  expect(logo.status(), await logo.text()).toBe(200);
  const phone = await owner.patch(`/api/v1/branches/${main.id}`, { data: { phone: "014445566" } });
  expect(phone.status(), await phone.text()).toBe(200);
  const { token } = await make(owner, await issue());
  const body = await (await request.get(`${PUBLIC}/${token}`, from())).json();
  expect(body).toMatchObject({ hasLogo: true, phone: "014445566" });
  const image = await request.get(`${PUBLIC}/${token}/logo`, from());
  expect(image.headers()["content-type"]).toBe("image/png");
  expect((await image.body()).toString("base64")).toBe(png);
});

test("making the link counts as giving the document, once", async ({ newClient }) => {
  const { owner, issue } = await setUp(newClient);
  const id = await issue();
  await make(owner, id);
  expect(await errorOf(await owner.post(`${PATH}/${id}/link`))).toEqual([
    409,
    "Este comprobante ya tiene un enlace. Actualiza la página.",
  ]);
  const { deliveries } = await (await owner.get(`${PATH}/${id}/deliveries`)).json();
  expect(deliveries).toMatchObject([{ method: "link" }]);
  // Only a paper is said by who prints it.
  const said = await owner.post(`${PATH}/${id}/deliveries`, {
    data: { method: "link" },
    headers: { "Idempotency-Key": randomUUID() },
  });
  expect(said.status()).toBe(400);
});

test("two at the same time make one link", async ({ newClient }) => {
  const { owner, issue } = await setUp(newClient);
  const id = await issue();
  const answers = await Promise.all([1, 2, 3].map(() => owner.post(`${PATH}/${id}/link`)));
  expect(answers.map((answer) => answer.status()).sort()).toEqual([201, 409, 409]);
});

test("turned off, it stops working for good, and the next one is another", async ({ newClient, request }) => {
  const { owner, issue } = await setUp(newClient);
  const id = await issue();
  const none = [409, "Este comprobante ya no tiene un enlace. Actualiza la página."];
  expect(await errorOf(await owner.delete(`${PATH}/${id}/link`))).toEqual(none);
  const first = await make(owner, id);
  const off = await owner.delete(`${PATH}/${id}/link`);
  expect([off.status(), await off.json()]).toEqual([200, { link: null }]);
  expect(await linkOf(owner, id)).toBeNull();
  for (const file of ["", "/xml", "/logo"]) {
    expect(await errorOf(await request.get(`${PUBLIC}/${first.token}${file}`, from()))).toEqual(OFF);
  }
  const second = await make(owner, id);
  expect(second.token).not.toBe(first.token);
  expect((await request.get(`${PUBLIC}/${second.token}`, from())).status()).toBe(200);
  expect(await errorOf(await request.get(`${PUBLIC}/${first.token}`, from()))).toEqual(OFF);
  const log = await (await owner.get(`/api/v1/audit-log?entity=sales_document&entityId=${id}`)).json();
  const actions: string[] = log.entries.map(({ action }: { action: string }) => action);
  expect(actions.filter((action) => action === "sales_document.link_turned_off")).toHaveLength(1);
  expect(actions.filter((action) => action === "sales_document.link_made")).toHaveLength(2);
  // Whoever reads the log must not be able to open the document with it.
  expect(JSON.stringify(log)).not.toContain(second.token);
});

test("one that SUNAT has not accepted says so, and one that is not valid gets no link", async ({
  newClient,
  request,
}) => {
  const { owner, issue, reaches } = await setUp(newClient);
  const { token } = await make(owner, await issue("processing"));
  const pending = await (await request.get(`${PUBLIC}/${token}`, from())).json();
  expect(pending).toMatchObject({ accepted: false, document: { number: 1 } });
  const rejected = await issue("rejected");
  await reaches(rejected, "rejected");
  expect(await errorOf(await owner.post(`${PATH}/${rejected}/link`))).toEqual([
    409,
    "Este comprobante ya no se puede entregar. Actualiza la página para ver qué pasó.",
  ]);
  expect(await linkOf(owner, rejected)).toBeNull();
});

test("who may make it, see it and turn it off", async ({ newClient, newBranchClient, request }) => {
  const { owner, tenantId, main, north, issue } = await setUp(newClient);
  const id = await issue();
  const path = `${PATH}/${id}/link`;
  const all = (client: APIRequestContext) => [client.get(path), client.post(path), client.delete(path)];
  const warehouse = await newBranchClient(tenantId, [main.id], "warehouse");
  for (const answer of await Promise.all(all(warehouse))) expect(answer.status()).toBe(403);
  for (const answer of await Promise.all(all(request))) expect(answer.status()).toBe(401);
  const elsewhere = await newBranchClient(tenantId, [north.id], "sales");
  const stranger = await newClient(newTenantId(), "owner");
  for (const client of [elsewhere, stranger]) {
    for (const answer of await Promise.all(all(client))) expect(await errorOf(answer)).toEqual(NOT_FOUND);
  }
  const seller = await newBranchClient(tenantId, [main.id], "sales");
  const { token } = await make(seller, id);
  // The accountant only reads that branch, and gives documents there too.
  const accountant = await newBranchClient(tenantId, [north.id], "accountant");
  expect((await linkOf(accountant, id)).token).toBe(token);
  expect((await accountant.delete(path)).status()).toBe(200);
  expect(await linkOf(owner, id)).toBeNull();
});

test("what is not a token, and too many tries from one address", async ({ request }) => {
  const incomplete = [404, "Este enlace no está completo. Ábrelo tal como te lo enviaron."];
  for (const token of [
    "B001-1",
    randomUUID(),
    "a".repeat(42),
    "a".repeat(44),
    "a".repeat(43),
    `${"a".repeat(42)}%27`,
  ]) {
    expect(await errorOf(await request.get(`${PUBLIC}/${token}`, from()))).toEqual(incomplete);
  }
  // Another address of the same connection counts as the same one.
  const network = `2001:db8:${group()}:${group()}`;
  const get = (end: number) =>
    request.get(`${PUBLIC}/${"a".repeat(43)}`, { headers: { "CF-Connecting-IP": `${network}::${end.toString(16)}` } });
  // The minutes of the limit are those of the clock, so the tries may fall in two.
  let last = await get(1);
  for (let tries = 2; tries < 130 && last.status() !== 429; tries++) last = await get(tries);
  expect(await errorOf(last)).toEqual([429, "Demasiados intentos. Espera un minuto y vuelve a intentarlo."]);
  expect((await request.get(`${PUBLIC}/${"a".repeat(43)}`, from())).status()).toBe(404);
});
