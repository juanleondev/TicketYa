import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/lib/hash";
import { seedTenant } from "./seed";

const BASE = "https://app.test/api";

describe("GET /api/health", () => {
  it("responds ok", async () => {
    const response = await exports.default.fetch(`${BASE}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });
});

describe("route guards", () => {
  it("require a session on admin routes", async () => {
    const response = await exports.default.fetch(`${BASE}/v1/admin/me`);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: expect.any(String) });
  });

  it("require a device token on POS routes", async () => {
    const response = await exports.default.fetch(`${BASE}/v1/pos/bootstrap`);
    expect(response.status).toBe(401);
  });

  it("no longer serve the old sync routes", async () => {
    const response = await exports.default.fetch(`${BASE}/v1/sync/pull`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: expect.any(String) });
  });
});

describe("POST /api/v1/connectors/:id/ingest", () => {
  const batch = {
    mode: "incremental",
    runId: "run_1",
    index: 0,
    products: [{ externalId: "1", name: "Tubo PVC 1/2", price: 1050 }],
  };

  it("rejects an invalid agent token", async () => {
    const { connectorId } = await seedTenant({ agentTokenHash: await sha256Hex("good-token") });
    const response = await exports.default.fetch(`${BASE}/v1/connectors/${connectorId}/ingest`, {
      method: "POST",
      headers: { authorization: "Bearer wrong-token", "content-type": "application/json" },
      body: JSON.stringify(batch),
    });
    expect(response.status).toBe(401);
  });

  it("queues a valid batch", async () => {
    const { connectorId } = await seedTenant({ agentTokenHash: await sha256Hex("good-token") });
    const response = await exports.default.fetch(`${BASE}/v1/connectors/${connectorId}/ingest`, {
      method: "POST",
      headers: { authorization: "Bearer good-token", "content-type": "application/json" },
      body: JSON.stringify(batch),
    });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ queued: 1 });
  });

  it("requires the final batch to say how many batches the run has", async () => {
    const { connectorId } = await seedTenant({ agentTokenHash: await sha256Hex("good-token") });
    const response = await exports.default.fetch(`${BASE}/v1/connectors/${connectorId}/ingest`, {
      method: "POST",
      headers: { authorization: "Bearer good-token", "content-type": "application/json" },
      body: JSON.stringify({ ...batch, final: true }),
    });
    expect(response.status).toBe(400);
  });
});
