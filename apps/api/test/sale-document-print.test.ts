import { env, exports } from "cloudflare:workers";
import type { PrintDocumentRequest } from "@ticketya/contracts";
import { newId, type PosBootstrapResponse, type PosSaleNotesResponse } from "@ticketya/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { activateDevice, createOnboardedOwner, deviceFetch } from "./helpers";

const document = {
  id: crypto.randomUUID(),
  type: "boleta",
  series: "B001",
  number: 12,
  issuedAt: "2026-12-30T10:00:00.000Z",
  issuer: { ruc: "20123456789", name: "Ferretería El Tornillo S.A.C.", address: null },
  customer: null,
  lines: [{ description: "Martillo", quantity: "2.0000", unitName: "Unidad", unitPrice: "7.5000000", total: "15.00" }],
  ...{ taxed: "12.71", exempt: "0.00", unaffected: "0.00", igvPercentage: "18.00", igv: "2.29", total: "15.00" },
  words: "SON QUINCE CON 00/100 SOLES",
  hash: "abc=",
  qrText: "20123456789|03|B001|12|2.29|15.00|2026-12-30|0|-|abc=",
};

let asked: PrintDocumentRequest[];
let previewed: PrintDocumentRequest[];
let shared: PrintDocumentRequest[];
let answer: () => unknown;
const erp = {
  async printDocument(secret: string, request: PrintDocumentRequest) {
    if (secret !== "erp-service-secret") throw new Error("Wrong ERP_SERVICE_SECRET");
    asked.push(request);
    return answer();
  },
  async previewDocument(secret: string, request: PrintDocumentRequest) {
    if (secret !== "erp-service-secret") throw new Error("Wrong ERP_SERVICE_SECRET");
    previewed.push(request);
    return answer();
  },
  async shareDocument(secret: string, request: PrintDocumentRequest) {
    if (secret !== "erp-service-secret") throw new Error("Wrong ERP_SERVICE_SECRET");
    shared.push(request);
    return answer();
  },
};
beforeEach(() => {
  asked = [];
  previewed = [];
  shared = [];
  // A cost sent by mistake must not go further.
  answer = () => ({ status: "ready", document: { ...document, cost: 3 } });
  Object.assign(env, { ERP_CATALOG: erp });
});

const setErp = (tenantId: string, enabled: boolean) =>
  env.DB.prepare("UPDATE tenant_settings SET erp_enabled_at = ? WHERE tenant_id = ?")
    .bind(enabled ? Date.now() : null, tenantId)
    .run();

/** A register of a business with the ERP, which sold something. */
async function setup() {
  const owner = await createOnboardedOwner();
  const { client, tenantId, onboarding, userId } = owner;
  await setErp(tenantId, true);
  const token = await activateDevice(client, onboarding.registerId);
  const bootstrap = (await (await deviceFetch(token, "/v1/pos/bootstrap")).json()) as PosBootstrapResponse;
  let number = 0;
  const sell = async (requestedDocument: "boleta" | null = "boleta") => {
    const note = {
      ...{ id: newId(), storeId: bootstrap.store.id, registerId: bootstrap.register.id },
      ...{ series: bootstrap.register.series, number: ++number, sellerId: userId, requestedDocument },
      items: [{ id: newId(), productId: null, description: "Martillo", quantity: 2, unitPrice: 750, discount: 0 }],
      payments: [{ id: newId(), paymentMethodId: bootstrap.paymentMethods[0]?.id, amount: 1500 }],
      issuedAt: new Date().toISOString(),
    };
    const response = await deviceFetch(token, "/v1/pos/sale-notes", { method: "POST", json: { saleNotes: [note] } });
    expect(((await response.json()) as PosSaleNotesResponse).accepted).toEqual([note.id]);
    return note.id;
  };
  const print = async (id: string, json: unknown = { sellerId: userId }, device = token) => {
    const response = await deviceFetch(device, `/v1/pos/sale-notes/${id}/document/print`, { method: "POST", json });
    return { status: response.status, body: await response.json() };
  };
  return { ...owner, token, bootstrap, sell, print };
}

describe("printing the document of a sale at its register", () => {
  it("asks the ERP and gives only what the paper needs", async () => {
    const { tenantId, userId, sell, print } = await setup();
    const id = await sell();
    expect(await print(id)).toEqual({ status: 200, body: { status: "ready", document } });
    expect(asked).toEqual([{ tenantId, saleNoteId: id, userId }]);
    answer = () => ({ status: "available", type: "boleta", series: "B001", number: 12, cost: 3 });
    expect(await print(id, { sellerId: userId, onlyCheck: true })).toEqual({
      status: 200,
      body: { status: "available", type: "boleta", series: "B001", number: 12 },
    });
    expect(asked[1]).toMatchObject({ onlyCheck: true });
    answer = () => ({ status: "ready", document });
    // Again, for another copy: the ERP is who saves it only once.
    expect((await print(id)).body).toMatchObject({ status: "ready" });
  });

  it("passes on that it is not ready, or that it must not be given", async () => {
    const { sell, print } = await setup();
    const id = await sell();
    answer = () => ({ status: "pending" });
    expect(await print(id)).toEqual({ status: 200, body: { status: "pending" } });
    answer = () => ({ status: "refused", reason: "No se pudo emitir." });
    expect(await print(id)).toEqual({ status: 200, body: { status: "refused", reason: "No se pudo emitir." } });
  });

  it("answers soon when the ERP is down, slow, answers something else or is not there", async () => {
    const { tenantId, sell, print } = await setup();
    const id = await sell();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const unavailable = { status: 200, body: { status: "unavailable" } };
    answer = () => {
      throw new Error("Network connection lost.");
    };
    expect(await print(id)).toEqual(unavailable);
    answer = () => ({ status: "ready", document: { hello: "world" } });
    expect(await print(id)).toEqual(unavailable);
    answer = () => new Promise((resolve) => setTimeout(resolve, 8000));
    const start = Date.now();
    expect(await print(id)).toEqual(unavailable);
    expect(Date.now() - start).toBeLessThan(6500);
    log.mockRestore();
    Object.assign(env, { ERP_CATALOG: undefined });
    expect(await print(id)).toEqual(unavailable);
    Object.assign(env, { ERP_CATALOG: erp });
    await setErp(tenantId, false);
    asked = [];
    expect(await print(id)).toEqual(unavailable);
    expect(asked).toEqual([]);
  }, 20_000);

  it("refuses a void sale and one without a document, without asking the ERP", async () => {
    const { client, sell, print } = await setup();
    const [voided, plain] = [await sell(), await sell(null)];
    await client.json(`/v1/admin/sale-notes/${voided}/void`, { method: "POST", json: { reason: "Error de prueba" } });
    expect(await print(voided)).toMatchObject({ status: 200, body: { status: "refused" } });
    expect(await print(plain)).toMatchObject({ status: 409, body: { error: expect.stringContaining("no se pidió") } });
    expect(asked).toEqual([]);
  });

  it("says that a sale is kept out of the ERP, without asking it", async () => {
    const { tenantId, sell, print } = await setup();
    const id = await sell();
    const hold = (value: string | null) =>
      env.DB.prepare("UPDATE domain_event SET delivery_hold = ? WHERE tenant_id = ? AND aggregate_id = ?")
        .bind(value, tenantId, id)
        .run();
    for (const [value, reason] of [
      ["review", "tiene que decidir"],
      ["left_out", "no se envió"],
      ["skipped", "no se envió"],
    ] as const) {
      await hold(value);
      expect((await print(id)).body).toEqual({ status: "refused", reason: expect.stringContaining(reason) });
    }
    expect(asked).toEqual([]);
    await hold(null);
    expect((await print(id)).body).toMatchObject({ status: "ready" });
  });

  it("is only for the register that sold it, of its own business", async () => {
    const [mine, other] = [await setup(), await setup()];
    const id = await mine.sell();
    const { register } = await mine.client.json<{ register: { id: string } }>(
      "/v1/admin/registers",
      { method: "POST", json: { name: "Caja 2", series: "NV02", storeId: mine.bootstrap.store.id } },
      201,
    );
    const second = await activateDevice(mine.client, register.id);
    expect((await mine.print(id, undefined, second)).status).toBe(404);
    expect((await other.print(id)).status).toBe(404);
    expect((await mine.print(crypto.randomUUID())).status).toBe(404);
    // Someone of another business cannot be who gives it.
    expect((await mine.print(id, { sellerId: other.userId })).status).toBe(409);
    expect((await mine.print(id, {})).status).toBe(400);
    expect((await mine.print(id, { sellerId: mine.userId, method: "a4" })).status).toBe(400);
    const anonymous = await exports.default.fetch(`https://app.test/api/v1/pos/sale-notes/${id}/document/print`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sellerId: mine.userId }),
    });
    expect(anonymous.status).toBe(401);
    expect(asked).toEqual([]);
  });
});

describe("the customer's link, from the register", () => {
  it("is asked for by who gives it, and only for a sale of the register that stands", async () => {
    const [mine, other] = [await setup(), await setup()];
    const id = await mine.sell();
    const share = async (json: unknown = { sellerId: mine.userId }, device = mine.token, sale = id) => {
      const path = `/v1/pos/sale-notes/${sale}/document/share`;
      const response = await deviceFetch(device, path, { method: "POST", json });
      return { status: response.status, body: await response.json() };
    };
    answer = () => ({ status: "ready", url: "https://erp.test/d/abc", token: "abc" });
    expect(await share()).toEqual({ status: 200, body: { status: "ready", url: "https://erp.test/d/abc" } });
    expect(shared).toEqual([{ tenantId: mine.tenantId, saleNoteId: id, userId: mine.userId }]);
    answer = () => ({ status: "pending" });
    expect(await share()).toEqual({ status: 200, body: { status: "pending" } });
    answer = () => {
      throw new Error("Network connection lost.");
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await share()).toEqual({ status: 200, body: { status: "unavailable" } });
    log.mockRestore();
    shared = [];

    const { register } = await mine.client.json<{ register: { id: string } }>(
      "/v1/admin/registers",
      { method: "POST", json: { name: "Caja 2", series: "NV02", storeId: mine.bootstrap.store.id } },
      201,
    );
    expect((await share(undefined, await activateDevice(mine.client, register.id))).status).toBe(404);
    expect((await share(undefined, other.token)).status).toBe(404);
    expect((await share({ sellerId: other.userId })).status).toBe(409);
    expect((await share({})).status).toBe(400);
    expect((await share({ sellerId: mine.userId, onlyCheck: true })).status).toBe(400);
    expect((await share(undefined, "not-a-device")).status).toBe(401);
    expect((await share(undefined, undefined, await mine.sell(null))).status).toBe(409);
    await mine.client.json(`/v1/admin/sale-notes/${id}/void`, { method: "POST", json: { reason: "Error de prueba" } });
    expect(await share()).toMatchObject({ status: 200, body: { status: "refused" } });
    expect(shared).toEqual([]);
  });
});

describe("the document of a sale in the panel", () => {
  const path = (id: string) => `/v1/admin/sale-notes/${id}/document/print`;

  it("is shown without giving it, and given by who prints it", async () => {
    const { client, tenantId, userId, sell } = await setup();
    const id = await sell();
    expect(await client.json(path(id), { method: "POST", json: { preview: true } })).toEqual({
      status: "ready",
      document,
    });
    expect(await client.json(path(id), { method: "POST", json: {} })).toMatchObject({ status: "ready" });
    const request = { tenantId, saleNoteId: id, userId };
    expect({ asked, previewed }).toEqual({ asked: [request], previewed: [request] });
  });

  it("is only of its own business, and refused when the sale is void", async () => {
    const [mine, other] = [await setup(), await setup()];
    const id = await mine.sell();
    await other.client.json(path(id), { method: "POST", json: {} }, 404);
    await mine.client.json(path(id), { method: "POST", json: { preview: "yes" } }, 400);
    await mine.client.json(`/v1/admin/sale-notes/${id}/void`, { method: "POST", json: { reason: "Error de prueba" } });
    expect(await mine.client.json(path(id), { method: "POST", json: { preview: true } })).toMatchObject({
      status: "refused",
    });
    const anonymous = await exports.default.fetch(`https://app.test/api${path(id)}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: "{}",
    });
    expect(anonymous.status).toBe(401);
    expect([...asked, ...previewed]).toEqual([]);
  });

  it("gets a link for the customer, only of its own business and of a sale that stands", async () => {
    const [mine, other] = [await setup(), await setup()];
    const id = await mine.sell();
    const share = `/v1/admin/sale-notes/${id}/document/share`;
    answer = () => ({ status: "ready", url: "https://erp.test/d/abc", token: "abc" });
    expect(await mine.client.json(share, { method: "POST" })).toEqual({
      status: "ready",
      url: "https://erp.test/d/abc",
    });
    expect(shared).toEqual([{ tenantId: mine.tenantId, saleNoteId: id, userId: mine.userId }]);
    answer = () => ({ status: "ready", url: "not a link" });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await mine.client.json(share, { method: "POST" })).toEqual({ status: "unavailable" });
    log.mockRestore();
    shared = [];
    await other.client.json(share, { method: "POST" }, 404);
    await mine.client.json(`/v1/admin/sale-notes/${id}/void`, { method: "POST", json: { reason: "Error de prueba" } });
    expect(await mine.client.json(share, { method: "POST" })).toMatchObject({ status: "refused" });
    expect(shared).toEqual([]);
  });
});
