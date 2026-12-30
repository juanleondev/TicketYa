import { env } from "cloudflare:workers";
import type { CustomerNameRequest } from "@ticketya/contracts";
import { beforeEach, expect, it, vi } from "vitest";
import { activateDevice, createOnboardedOwner, deviceFetch } from "./helpers";

const RUC = "20100070970";

let asked: CustomerNameRequest[];
let answer: () => unknown;
const erp = {
  async customerName(secret: string, request: CustomerNameRequest) {
    if (secret !== "erp-service-secret") throw new Error("Wrong ERP_SERVICE_SECRET");
    asked.push(request);
    return answer();
  },
};
beforeEach(() => {
  asked = [];
  // What the register does not need must not go further.
  answer = () => ({ status: "found", name: "EMPRESA S.A.C.", address: "Av. Uno 1" });
  Object.assign(env, { ERP_CATALOG: erp });
});

const setErp = (tenantId: string, enabled: boolean) =>
  env.DB.prepare("UPDATE tenant_settings SET erp_enabled_at = ? WHERE tenant_id = ?")
    .bind(enabled ? Date.now() : null, tenantId)
    .run();

async function setup() {
  const { client, tenantId, onboarding } = await createOnboardedOwner();
  await setErp(tenantId, true);
  const token = await activateDevice(client, onboarding.registerId);
  const find = async (json: unknown, device = token) => {
    const response = await deviceFetch(device, "/v1/pos/customer-name", { method: "POST", json });
    return { status: response.status, body: await response.json() };
  };
  return { tenantId, find };
}

it("asks the ERP for the business of the register, and gives only the name", async () => {
  const { tenantId, find } = await setup();
  const ruc = { docType: "ruc", docNumber: RUC };
  expect(await find(ruc)).toEqual({ status: 200, body: { status: "found", name: "EMPRESA S.A.C." } });
  expect(asked).toEqual([{ tenantId, ...ruc }]);
  answer = () => ({ status: "not_found" });
  expect(await find({ docType: "dni", docNumber: "45678912" })).toEqual({ status: 200, body: { status: "not_found" } });
});

it("refuses other numbers and other devices without asking", async () => {
  const { find } = await setup();
  const bad = [
    { docType: "ruc", docNumber: "20100070971" },
    { docType: "ruc", docNumber: "45678912" },
    { docType: "dni", docNumber: "4567891" },
    { docType: "ce", docNumber: "45678912" },
    {},
  ];
  for (const json of bad) expect((await find(json)).status, JSON.stringify(json)).toBe(400);
  expect((await find({ docType: "ruc", docNumber: RUC }, "wrong")).status).toBe(401);
  expect(asked).toEqual([]);
});

it("is unavailable soon when the ERP is down, slow, old or not there, and logs no personal data", async () => {
  const { tenantId, find } = await setup();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const ruc = { docType: "ruc", docNumber: RUC };
  const unavailable = { status: 200, body: { status: "unavailable" } };
  answer = () => {
    throw new Error(`Failed for ${RUC}`);
  };
  expect(await find(ruc)).toEqual(unavailable);
  answer = () => ({ status: "found", name: "" });
  expect(await find(ruc)).toEqual(unavailable);
  answer = () => new Promise((resolve) => setTimeout(resolve, 7000));
  const start = Date.now();
  expect(await find(ruc)).toEqual(unavailable);
  expect(Date.now() - start).toBeLessThan(5500);
  // One deployed before this existed.
  Object.assign(env, { ERP_CATALOG: {} });
  expect(await find(ruc)).toEqual(unavailable);
  expect(log).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(log.mock.calls)).not.toContain(RUC);
  log.mockRestore();
  Object.assign(env, { ERP_CATALOG: undefined });
  expect(await find(ruc)).toEqual(unavailable);
  Object.assign(env, { ERP_CATALOG: erp });
  await setErp(tenantId, false);
  asked = [];
  expect(await find(ruc)).toEqual(unavailable);
  expect(asked).toEqual([]);
}, 20_000);

it("limits how often each register asks", async () => {
  const [one, other] = [await setup(), await setup()];
  const dni = { docType: "dni", docNumber: "45678912" };
  const statuses = [];
  for (let count = 0; count < 45; count++) statuses.push((await one.find(dni)).status);
  expect(statuses[0]).toBe(200);
  // The window may turn over once in between.
  expect(statuses).toContain(429);
  expect((await other.find(dni)).status).toBe(200);
});
