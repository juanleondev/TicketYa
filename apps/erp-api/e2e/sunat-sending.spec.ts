import { randomUUID } from "node:crypto";
import { unzipSync } from "fflate";
import { newOpensslPfx } from "../test/einvoicing/certificates";
import { RUC } from "../test/einvoicing/samples";
import { type APIRequestContext, createTwoBranches, errorOf, expect, test } from "./helpers";

const PATH = "/api/v1/sales-documents";
const UNKNOWN = "01900000-0000-7000-8000-00000000ffff";
type NewClient = Parameters<typeof createTwoBranches>[0];

/** The fake SUNAT answers what the text of a line asks for: see `einvoicing/fake.ts`. */
async function setUp(newClient: NewClient) {
  const tenant = await createTwoBranches(newClient);
  const { owner, main } = tenant;
  const add = (path: string, data: object) =>
    owner.post(path, { data, headers: { "Idempotency-Key": randomUUID() } }).then(async (response) => {
      expect(response.status(), await response.text()).toBe(201);
      return response.json();
    });
  const customer = { docType: "ruc", docNumber: "20999999027", name: "Constructora Prueba S.A.", isCustomer: true };
  const { party } = await add("/api/v1/parties", customer);
  const issue = async (scenario = "accepted", more: object = {}) => {
    const lines = [{ description: `Taladro [sunat:${scenario}]`, quantity: "1", unitPrice: "118" }];
    const payment = { condition: "cash", payments: [{ method: "cash" }] };
    const sale = { branchId: main.id, type: "factura", customerId: party.id, lines, payment, ...more };
    const { document } = await add(PATH, sale);
    expect(document.status).toBe("pending");
    return document.id as string;
  };
  return { ...tenant, issue };
}

async function sendingOf(client: APIRequestContext, id: string) {
  const response = await client.get(`${PATH}/${id}/sending`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).sending;
}

/** The queue works on its own, so the tests wait for it. */
async function settled(client: APIRequestContext, id: string, status: string) {
  await expect.poll(async () => (await sendingOf(client, id)).status, { timeout: 20_000 }).toBe(status);
  const sending = await sendingOf(client, id);
  return { ...sending, calls: sending.attempts.map((row: Record<string, string>) => `${row.kind}:${row.outcome}`) };
}

test.describe("each answer of SUNAT", () => {
  test("accepted: sent by itself after issuing, with its receipt saved", async ({ newClient }) => {
    const { owner, issue } = await setUp(newClient);
    const id = await issue();
    expect(await settled(owner, id, "accepted")).toEqual({
      status: "accepted",
      nextTryAt: null,
      lastDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      paused: false,
      hash: expect.any(String),
      files: { xml: true, cdr: true },
      calls: ["send:accepted"],
      attempts: [
        {
          id: expect.any(String),
          kind: "send",
          at: expect.any(String),
          outcome: "accepted",
          answeredAt: expect.any(String),
          issues: [],
          hasReceipt: true,
        },
      ],
    });
    const { entries } = await (await owner.get("/api/v1/audit-log?entity=sales_document")).json();
    expect(entries.map(({ action }: { action: string }) => action).sort()).toEqual([
      "sales_document.created",
      "sales_document.sent",
    ]);
  });

  for (const [scenario, status, calls] of [
    ["observed", "accepted", ["send:accepted"]],
    ["rejected", "rejected", ["send:rejected"]],
    ["invalid", "needs_fix", ["send:not_reported"]],
    ["conflict", "conflict", ["send:already_registered", "lookup:accepted"]],
  ] as const) {
    test(`${scenario}: ${status}, and says why`, async ({ newClient }) => {
      const { owner, issue } = await setUp(newClient);
      const sending = await settled(owner, await issue(scenario), status);
      expect(sending.calls).toEqual(calls);
      expect(sending.nextTryAt).toBeNull();
      expect(sending.attempts[0].issues).toEqual([{ code: expect.any(String), message: expect.any(String) }]);
    });
  }

  for (const [scenario, status, outcome] of [
    ["unavailable", "pending", "not_reported"],
    ["timeout_after_accepting", "unknown", "unknown"],
    ["timeout_before_arriving", "unknown", "unknown"],
    ["processing", "processing", "processing"],
  ] as const) {
    test(`${scenario}: ${status}, and it is tried again in a minute`, async ({ newClient }) => {
      const { owner, issue } = await setUp(newClient);
      const id = await issue(scenario);
      await expect
        .poll(async () => (await sendingOf(owner, id)).attempts[0]?.outcome, { timeout: 20_000 })
        .toBe(outcome);
      const sending = await sendingOf(owner, id);
      expect(sending.status).toBe(status);
      const wait = Date.parse(sending.nextTryAt) - Date.parse(sending.attempts[0].at);
      expect(wait).toBeGreaterThan(55_000);
      expect(wait).toBeLessThan(90_000);
    });
  }

  test("a boleta is sent too", async ({ newClient }) => {
    const { owner, issue } = await setUp(newClient);
    const id = await issue("accepted", { type: "boleta", customerId: null });
    expect((await settled(owner, id, "accepted")).calls).toEqual(["send:accepted"]);
  });
});

test.describe("try again now", () => {
  const retry = (client: APIRequestContext, id: string) => client.post(`${PATH}/${id}/sending/retry`);

  test("one without answer is asked for, not sent twice", async ({ newClient }) => {
    const { owner, issue } = await setUp(newClient);
    const id = await issue("timeout_after_accepting");
    await settled(owner, id, "unknown");
    expect((await retry(owner, id)).status()).toBe(202);
    expect((await settled(owner, id, "accepted")).calls).toEqual(["send:unknown", "lookup:accepted"]);
    expect(await errorOf(await retry(owner, id))).toEqual([409, "Este comprobante no se puede enviar otra vez."]);
  });

  test("one with wrong data goes again with the same number", async ({ newClient }) => {
    const { owner, issue } = await setUp(newClient);
    const id = await issue("invalid");
    const before = await settled(owner, id, "needs_fix");
    expect((await retry(owner, id)).status()).toBe(202);
    await expect.poll(async () => (await sendingOf(owner, id)).attempts.length, { timeout: 20_000 }).toBe(3);
    const after = await settled(owner, id, "needs_fix");
    expect(after.calls).toEqual(["send:not_reported", "lookup:not_found", "send:not_reported"]);
    expect(before.hash).not.toBeNull();
  });
});

test.describe("close by hand", () => {
  const close = (client: APIRequestContext, id: string, data: object) => client.post(`${PATH}/${id}/close`, { data });
  const reason = "El cliente desistió de la compra";

  test("one with wrong data is cancelled, and is not sent again", async ({ newClient }) => {
    const { owner, issue } = await setUp(newClient);
    const id = await issue("invalid");
    await settled(owner, id, "needs_fix");
    expect(await errorOf(await close(owner, id, { as: "expired", reason, goods: "returned" }))).toEqual([
      409,
      expect.stringContaining("todavía se puede enviar"),
    ]);
    const closed = await close(owner, id, { as: "cancelled", reason, goods: "returned" });
    expect(closed.status(), await closed.text()).toBe(200);
    expect((await closed.json()).sending).toMatchObject({ status: "cancelled", nextTryAt: null });
    expect((await close(owner, id, { as: "cancelled", reason, goods: "returned" })).status()).toBe(409);
    expect((await owner.post(`${PATH}/${id}/sending/retry`)).status()).toBe(409);
    // It is still there, with its number.
    expect((await (await owner.get(`${PATH}/${id}`)).json()).document).toMatchObject({
      status: "cancelled",
      number: 1,
    });
    const { entries } = await (await owner.get("/api/v1/audit-log?entity=sales_document")).json();
    expect(entries[0]).toMatchObject({ action: "sales_document.closed", after: { status: "cancelled", reason } });
  });

  test("a rejected one gives back its goods and its debt, and the sale is issued again", async ({ newClient }) => {
    const { owner, issue } = await setUp(newClient);
    const { units } = await (await owner.get("/api/v1/units")).json();
    const unitId = units.find((row: { sunatCode: string }) => row.sunatCode === "NIU").id;
    const headers = { "Idempotency-Key": randomUUID() };
    const created = await owner.post("/api/v1/products", { data: { name: "Taladro", unitId }, headers });
    const { id: productId } = (await created.json()).product;
    const stock = async () => (await (await owner.get(`/api/v1/stock/${productId}`)).json()).quantity;
    const line = (scenario: string) => ({
      lines: [{ productId, description: `Taladro [sunat:${scenario}]`, quantity: "2", unitPrice: "59" }],
    });
    const id = await issue("rejected", line("rejected"));
    await settled(owner, id, "rejected");
    expect(await stock()).toBe("-2.0000");
    expect((await close(owner, id, { as: "accepted", reason, checkedInSunat: true })).status()).toBe(409);
    expect((await close(owner, id, { as: "superseded", reason, goods: "returned" })).status()).toBe(200);
    expect(await stock()).toBe("0.0000");
    // It was paid: that is money of the customer now.
    expect((await (await owner.get(`${PATH}/${id}`)).json()).document.payment).toMatchObject({
      balance: "0.00",
      toReturn: "118.00",
    });
    expect((await (await owner.get("/api/v1/sunat-attention")).json()).total).toBe(0);

    await settled(owner, await issue("accepted", line("accepted")), "accepted");
    expect(await stock()).toBe("-2.0000");
  });

  test("a conflict is replaced, or confirmed after looking it up", async ({ newClient }) => {
    const { owner, issue } = await setUp(newClient);
    const [replaced, ours] = [await issue("conflict"), await issue("conflict")];
    for (const id of [replaced, ours]) await settled(owner, id, "conflict");
    expect(
      (await close(owner, replaced, { as: "superseded", reason, goods: "returned", checkedInSunat: true })).status(),
    ).toBe(200);
    expect((await close(owner, ours, { as: "accepted", reason })).status()).toBe(409);
    expect((await close(owner, ours, { as: "accepted", reason, checkedInSunat: true })).status()).toBe(200);
    expect((await sendingOf(owner, replaced)).status).toBe("superseded");
    expect((await sendingOf(owner, ours)).status).toBe("accepted");
  });

  test("not an accepted one, nor one that SUNAT may have", async ({ newClient }) => {
    const { owner, issue } = await setUp(newClient);
    const [accepted, unknown] = [await issue(), await issue("timeout_after_accepting")];
    await settled(owner, accepted, "accepted");
    await settled(owner, unknown, "unknown");
    for (const id of [accepted, unknown]) {
      expect(
        (await close(owner, id, { as: "cancelled", reason, goods: "returned", checkedInSunat: true })).status(),
      ).toBe(409);
    }
  });

  test("only the owner, of that business, and with a reason", async ({ newClient, request }) => {
    const { tenantId, owner, issue } = await setUp(newClient);
    const id = await issue("invalid");
    await settled(owner, id, "needs_fix");
    const data = { as: "cancelled", reason, goods: "returned" };
    for (const role of ["accountant", "sales", "warehouse"] as const) {
      expect((await close(await newClient(tenantId, role), id, data)).status()).toBe(403);
    }
    expect((await close(request, id, data)).status()).toBe(401);
    expect((await close((await setUp(newClient)).owner, id, data)).status()).toBe(404);
    for (const wrong of [
      { as: "cancelled" },
      { as: "cancelled", reason: "no", goods: "returned" },
      { as: "cancelled", reason },
      { as: "voided", reason },
    ]) {
      expect((await close(owner, id, wrong)).status()).toBe(400);
    }
    expect((await sendingOf(owner, id)).status).toBe("needs_fix");
  });
});

test.describe("the files", () => {
  test("the signed XML and the CDR of an accepted one, as they were saved", async ({ newClient }) => {
    const { owner, issue } = await setUp(newClient);
    const id = await issue("accepted", { lines: [{ description: "Ñandú & Cía", quantity: "1", unitPrice: "118" }] });
    await settled(owner, id, "accepted");
    const xml = await owner.get(`${PATH}/${id}/sending/xml`);
    expect(xml.status()).toBe(200);
    expect(xml.headers()).toMatchObject({
      "content-type": "application/xml",
      "content-disposition": expect.stringMatching(/^attachment; filename="\d{11}-01-F001-1\.xml"$/),
      "cache-control": "private, no-store",
    });
    const text = (await xml.body()).toString("utf8");
    expect(text.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(text).toContain("Ñandú");
    const cdr = await owner.get(`${PATH}/${id}/sending/cdr`);
    expect(cdr.status()).toBe(200);
    expect(cdr.headers()["content-type"]).toBe("application/zip");
    expect(cdr.headers()["content-disposition"]).toMatch(/filename="R-\d{11}-01-F001-1\.zip"$/);
    expect(Object.keys(unzipSync(new Uint8Array(await cdr.body())))).toHaveLength(1);
  });

  test("a rejected one has both; one that SUNAT did not receive, only its XML", async ({ newClient }) => {
    const { owner, issue } = await setUp(newClient);
    const rejected = await issue("rejected");
    expect((await settled(owner, rejected, "rejected")).files).toEqual({ xml: true, cdr: true });
    const waiting = await issue("unavailable");
    await expect
      .poll(async () => (await sendingOf(owner, waiting)).attempts[0]?.outcome, { timeout: 20_000 })
      .toBe("not_reported");
    expect((await sendingOf(owner, waiting)).files).toEqual({ xml: true, cdr: false });
    expect((await owner.get(`${PATH}/${waiting}/sending/xml`)).status()).toBe(200);
    expect(await errorOf(await owner.get(`${PATH}/${waiting}/sending/cdr`))).toEqual([
      404,
      "SUNAT todavía no entrega la constancia (CDR) de este comprobante.",
    ]);
  });
});

test("the CDR of another document with its number is not offered", async ({ newClient }) => {
  const { owner, issue } = await setUp(newClient);
  const id = await issue("conflict");
  expect((await settled(owner, id, "conflict")).files).toEqual({ xml: true, cdr: false });
  expect((await owner.get(`${PATH}/${id}/sending/cdr`)).status()).toBe(404);
});

test.describe("a blocked account", () => {
  test("stops everything until the owner resumes it", async ({ newClient }) => {
    const { tenantId, owner, issue } = await setUp(newClient);
    const get = async () => (await (await owner.get("/api/v1/sunat-sending")).json()).sending;
    const guides = { pause: null, unresolved: {} };
    expect(await get()).toEqual({ pause: null, unresolved: {}, guides });
    expect(await errorOf(await owner.post("/api/v1/sunat-sending/resume"))).toEqual([
      409,
      "El envío a SUNAT no está en pausa.",
    ]);

    const blocked = await issue("account_blocked");
    await expect.poll(async () => (await get()).pause, { timeout: 20_000 }).not.toBeNull();
    const waiting = await issue();
    expect(await errorOf(await owner.post(`${PATH}/${waiting}/sending/retry`))).toEqual([
      409,
      "El envío a SUNAT está en pausa. El dueño debe reanudarlo.",
    ]);
    expect(await get()).toEqual({
      pause: { since: expect.any(String), issues: [{ code: expect.any(String), message: expect.any(String) }] },
      unresolved: { pending: 2 },
      guides,
    });
    expect(await sendingOf(owner, waiting)).toMatchObject({
      status: "pending",
      paused: true,
      files: { xml: false, cdr: false },
      attempts: [],
    });
    expect(await errorOf(await owner.get(`${PATH}/${waiting}/sending/xml`))).toEqual([
      404,
      "Este comprobante todavía no tiene XML: aún no se envía a SUNAT.",
    ]);

    const sales = await newClient(tenantId, "sales");
    expect((await sales.get("/api/v1/sunat-sending")).status()).toBe(403);
    expect((await sales.post("/api/v1/sunat-sending/resume")).status()).toBe(403);

    expect((await owner.post("/api/v1/sunat-sending/resume")).status()).toBe(200);
    // The first one is still blocked, so it may stop again before or after the other goes out.
    await expect
      .poll(async () => (await sendingOf(owner, blocked)).attempts.length, { timeout: 20_000 })
      .toBeGreaterThan(1);
    const { entries } = await (await owner.get("/api/v1/audit-log?entity=sunat_pause")).json();
    expect(entries.map(({ action }: { action: string }) => action)).toContain("sunat_pause.resumed");
  });
});

test.describe("who may see it", () => {
  test("only their branches, and never another business", async ({ newClient, newBranchClient, request }) => {
    const { tenantId, owner, main, north, issue } = await setUp(newClient);
    const id = await issue();
    await settled(owner, id, "accepted");
    const elsewhere = await newBranchClient(tenantId, [north.id], "sales");
    const other = await setUp(newClient);
    for (const client of [elsewhere, other.owner]) {
      for (const path of ["sending", "sending/xml", "sending/cdr"]) {
        expect(await errorOf(await client.get(`${PATH}/${id}/${path}`))).toEqual([404, "Comprobante no encontrado."]);
      }
      expect(await errorOf(await client.post(`${PATH}/${id}/sending/retry`))).toEqual([
        404,
        "Comprobante no encontrado.",
      ]);
    }
    const here = await newBranchClient(tenantId, [main.id], "sales");
    expect((await sendingOf(here, id)).status).toBe("accepted");
    const [warehouse, accountant] = [await newClient(tenantId, "warehouse"), await newClient(tenantId, "accountant")];
    for (const path of ["sending", "sending/xml", "sending/cdr"]) {
      expect((await request.get(`${PATH}/${id}/${path}`)).status()).toBe(401);
      expect((await warehouse.get(`${PATH}/${id}/${path}`)).status()).toBe(403);
      expect((await accountant.get(`${PATH}/${id}/${path}`)).status()).toBe(200);
    }
    expect((await accountant.post(`${PATH}/${id}/sending/retry`)).status()).toBe(403);
    expect((await owner.get(`${PATH}/${UNKNOWN}/sending`)).status()).toBe(404);
    expect((await owner.get(`${PATH}/nope/sending`)).status()).toBe(400);
  });
});

test("a new certificate tries again what was waiting, signed with it", async ({ newClient }) => {
  const { owner, issue } = await setUp(newClient);
  expect((await owner.patch("/api/v1/company", { data: { ruc: RUC } })).status()).toBe(200);
  const id = await issue("unavailable");
  await expect.poll(async () => (await sendingOf(owner, id)).attempts[0]?.outcome, { timeout: 20_000 }).toBeTruthy();
  const before = await settled(owner, id, "pending");
  const certificate = { data: Buffer.from(newOpensslPfx("clave")).toString("base64"), password: "clave" };
  const sol = { user: "USUARIO1", password: "clave" };
  expect((await owner.put("/api/v1/sunat-account", { data: { certificate, sol } })).status()).toBe(200);
  await expect.poll(async () => (await sendingOf(owner, id)).attempts.length, { timeout: 20_000 }).toBe(3);
  expect(before.calls).toEqual(["send:not_reported"]);
  expect((await settled(owner, id, "pending")).calls).toEqual([
    "send:not_reported",
    "lookup:not_found",
    "send:not_reported",
  ]);
});
