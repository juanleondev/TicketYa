import { randomUUID } from "node:crypto";
import { createTwoBranches, errorOf, expect, test } from "./helpers";

const PATH = "/api/v1/sunat-attention";
type NewClient = Parameters<typeof createTwoBranches>[0];

async function setUp(newClient: NewClient) {
  const tenant = await createTwoBranches(newClient);
  /** The fake SUNAT answers what the line asks for. */
  const issue = async (scenario: string, branchId = tenant.main.id) => {
    const lines = [{ description: `Taladro [sunat:${scenario}]`, quantity: "1", unitPrice: "118" }];
    const response = await tenant.owner.post("/api/v1/sales-documents", {
      data: {
        branchId,
        type: "boleta",
        customerId: null,
        lines,
        payment: { condition: "cash", payments: [{ method: "cash" }] },
      },
      headers: { "Idempotency-Key": randomUUID() },
    });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).document.id as string;
  };
  return { ...tenant, issue };
}
const NONE = { due_soon: 0, late: 0, stopped: 0, delayed: 0 };

test("has what SUNAT rejected, with its reason, and not what it accepted", async ({ newClient }) => {
  const { owner, main, issue } = await setUp(newClient);
  const read = async () => (await owner.get(PATH)).json();
  expect(await read()).toEqual({
    page: 1,
    pageSize: 50,
    total: 0,
    sending: "on",
    counts: NONE,
    documents: [],
    voidTotal: 0,
    voids: [],
    guides: { sending: "on", total: 0, first: [] },
  });
  await issue("accepted");
  const id = await issue("rejected");
  await expect.poll(async () => (await read()).total, { timeout: 20_000 }).toBe(1);
  expect(await read()).toEqual({
    page: 1,
    pageSize: 50,
    total: 1,
    sending: "on",
    counts: { ...NONE, stopped: 1 },
    documents: [
      {
        id,
        branchId: main.id,
        type: "boleta",
        series: expect.any(String),
        number: 2,
        customerId: null,
        customerName: null,
        currency: "PEN",
        total: "118.00",
        issueDate: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
        lastDay: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
        status: "rejected",
        reason: "stopped",
        fromRegister: false,
        registered: false,
        issues: [{ code: expect.any(String), message: expect.any(String) }],
      },
    ],
    voidTotal: 0,
    voids: [],
    guides: { sending: "on", total: 0, first: [] },
  });
});

test("everyone knows that the sending is paused, until the owner resumes it", async ({ newClient }) => {
  const { tenantId, owner, issue } = await setUp(newClient);
  const seller = await newClient(tenantId, "sales");
  await issue("account_blocked");
  const sending = async () => (await (await seller.get(PATH)).json()).sending;
  await expect.poll(sending, { timeout: 20_000 }).toBe("paused");
  expect((await seller.get("/api/v1/sunat-sending")).status()).toBe(403);
  expect((await owner.post("/api/v1/sunat-sending/resume")).status()).toBe(200);
});

test("each one sees only their branches", async ({ newClient, newBranchClient }) => {
  const { tenantId, owner, main, north, issue } = await setUp(newClient);
  await issue("rejected", main.id);
  await issue("rejected", north.id);
  const total = async (client: typeof owner, query = "") => (await (await client.get(PATH + query)).json()).total;
  await expect.poll(() => total(owner), { timeout: 20_000 }).toBe(2);
  expect(await total(owner, `?branchId=${north.id}`)).toBe(1);
  const seller = await newBranchClient(tenantId, [main.id], "sales");
  expect(await total(seller)).toBe(1);
  expect((await seller.get(`${PATH}?branchId=${north.id}`)).status()).toBe(403);
});

test("compares what each day issued with what SUNAT accepted", async ({ newClient, newBranchClient }) => {
  const { tenantId, owner, main, north, issue } = await setUp(newClient);
  await issue("accepted", main.id);
  await issue("rejected", main.id);
  await issue("accepted", north.id);
  const days = async (client: typeof owner) => (await (await client.get(`${PATH}/days`)).json()).days;
  const day = { day: expect.stringMatching(/^\d{4}-\d\d-\d\d$/), rejected: 1, closed: 0, open: 0 };
  await expect.poll(() => days(owner), { timeout: 20_000 }).toEqual([{ ...day, issued: 3, accepted: 2 }]);
  expect(await days(await newBranchClient(tenantId, [main.id], "sales"))).toEqual([{ ...day, issued: 2, accepted: 1 }]);
  for (const query of ["from=2027-01-02&to=2027-01-01", "from=x", "branchId=x"]) {
    expect((await owner.get(`${PATH}/days?${query}`)).status(), query).toBe(400);
  }
});

test("refuses wrong filters and people without a session", async ({ newClient, request }) => {
  const { owner } = await setUp(newClient);
  for (const query of ["branchId=x", "page=0", "pageSize=1000"]) {
    expect((await owner.get(`${PATH}?${query}`)).status(), query).toBe(400);
  }
  expect((await errorOf(await request.get(PATH)))[0]).toBe(401);
});
