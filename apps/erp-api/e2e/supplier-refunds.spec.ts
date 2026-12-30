import { randomUUID } from "node:crypto";
import { type APIRequestContext, createTwoBranches, errorOf, expect, test } from "./helpers";
import * as setup from "./purchase-setup";
import { audited, type Data, daysAgo, UNKNOWN } from "./purchase-setup";

type NewClient = Parameters<typeof createTwoBranches>[0];

/** Purchases of 23.60 paid when they were made, and what goes back: each unit is 2.36. */
async function setUp(newClient: NewClient) {
  const tenant = await setup.setUp(newClient);
  const { owner } = tenant;
  const buy = (change: Data = {}) =>
    tenant.buy({ issueDate: daysAgo(3), receivedDate: daysAgo(3), payment: { method: "cash" }, ...change });
  const keyed = (path: string, data: Data, client = owner, key: string = randomUUID()) =>
    client.post(`${setup.PATH}/${path}`, { data, headers: { "Idempotency-Key": key } });
  let number = 0;
  const giveBack = async (purchase: { id: string; lines: { id: string }[] }, quantity: string) => {
    const lines = [{ purchaseLineId: purchase.lines[0]?.id, quantity }];
    const data = { series: "FC01", number: String(++number), issueDate: daysAgo(1), lines };
    const response = await keyed(`${purchase.id}/credit-notes`, data);
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).purchase.creditNotes.at(-1).id as string;
  };
  const refund = (id: string, data: Data = {}, client?: APIRequestContext, key?: string) =>
    keyed(`${id}/refunds`, { method: "transfer", amount: "11.8", ...data }, client, key);
  const refunded = async (id: string, data?: Data, client?: APIRequestContext) => {
    const response = await refund(id, data, client);
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).purchase;
  };
  const cancelRefund = (id: string, refundId: string, client = owner) =>
    client.post(`${setup.PATH}/${id}/refunds/${refundId}/void`, { data: { reason: "Mal digitado" } });
  const read = async (id: string) => (await (await owner.get(`${setup.PATH}/${id}`)).json()).purchase;
  const owed = async (id: string) => (await read(id)).payable.balance;
  const totals = async () => (await (await owner.get("/api/v1/payables?status=all")).json()).totals;
  return { ...tenant, buy, giveBack, refund, refunded, cancelRefund, read, owed, totals };
}

test("the money comes back in parts, and Por pagar stops taking it off", async ({ newClient }) => {
  const { owner, buy, giveBack, refunded, totals, debts, read } = await setUp(newClient);
  const { id, lines } = await buy();
  await buy({ payment: null });
  await giveBack({ id, lines }, "5");
  expect(await totals()).toEqual([{ currency: "PEN", balance: "11.80", overdue: expect.any(String) }]);
  const first = await refunded(id, { amount: "10", reference: " BCP   77 ", refundedDate: daysAgo(1) });
  expect(first.payable.balance).toBe("-1.80");
  expect(first.refunds).toEqual([
    {
      ...{ id: expect.any(String), amount: "10.00", method: "transfer", reference: "BCP 77" },
      ...{ refundedDate: daysAgo(1), createdAt: expect.any(String), voidedAt: null, voidReason: null },
    },
  ]);
  const second = await refunded(id, { amount: "1.8", method: "cash" });
  expect(second.payable.balance).toBe("0.00");
  expect(second.refunds.map((one: Data) => [one.amount, one.refundedDate])).toEqual([
    ["10.00", daysAgo(1)],
    ["1.80", daysAgo(0)],
  ]);
  expect(await read(id)).toEqual(second);
  expect(await totals()).toEqual([{ currency: "PEN", balance: "23.60", overdue: expect.any(String) }]);
  const moved = (await debts()).filter(({ reason }) => reason === "supplier_refund");
  expect(moved.map(({ amount, balance }) => [amount, balance])).toEqual([
    ["10.00", "-1.80"],
    ["1.80", "0.00"],
  ]);
  expect(await audited(owner, first.refunds[0].id, "supplier_refund")).toEqual(["supplier_refund.registered"]);
});

test("never more than what the supplier owes, nor when it owes nothing", async ({ newClient }) => {
  const { buy, giveBack, refund, owed, purchase, owner, cancel } = await setUp(newClient);
  const bought = await buy();
  const nothing = [409, "El proveedor no te debe nada por esta compra."];
  expect(await errorOf(await refund(bought.id))).toEqual(nothing);
  await giveBack(bought, "5");
  expect(await errorOf(await refund(bought.id, { amount: "11.81" }))).toEqual([
    409,
    "El proveedor te debe S/ 11.80: no puedes registrar S/ 11.81.",
  ]);
  expect(await owed(bought.id)).toBe("-11.80");
  // Never paid: what goes back only lowers what is owed.
  const unpaid = await buy({ payment: null });
  await giveBack(unpaid, "5");
  expect(await errorOf(await refund(unpaid.id))).toEqual(nothing);
  const draft = await setup.send(owner, purchase({ draft: true }));
  const { id: draftId } = (await draft.json()).purchase;
  expect((await errorOf(await refund(draftId)))[0]).toBe(409);
  const other = await buy({ payment: null });
  expect((await cancel(other.id)).status()).toBe(200);
  expect(await errorOf(await refund(other.id))).toEqual([409, "Esta compra está anulada."]);
});

test("a repeated request is saved once, and two at once never take too much", async ({ newClient }) => {
  const { buy, giveBack, refund, read } = await setUp(newClient);
  const bought = await buy();
  await giveBack(bought, "5");
  const key = randomUUID();
  const [one, again] = [
    await refund(bought.id, { amount: "1" }, undefined, key),
    await refund(bought.id, { amount: "1" }, undefined, key),
  ];
  expect([one.status(), again.status()]).toEqual([201, 201]);
  expect(await again.json()).toEqual(await one.json());
  expect((await refund(bought.id, { amount: "2" }, undefined, key)).status()).toBe(422);
  const tried = await Promise.all([1, 2, 3].map(() => refund(bought.id, { amount: "6" })));
  expect(tried.map((response) => response.status()).sort()).toEqual([201, 409, 409]);
  const { refunds, payable } = await read(bought.id);
  expect([refunds.length, payable.balance]).toEqual([2, "-4.80"]);
});

test("it is voided before what is behind it", async ({ newClient }) => {
  const { owner, buy, giveBack, refunded, cancelRefund, owed, read, cancel } = await setUp(newClient);
  const bought = await buy();
  const { id } = bought;
  const noteId = await giveBack(bought, "5");
  const {
    refunds: [{ id: refundId }],
    payments: [{ id: paymentId }],
  } = await refunded(id, { amount: "10" });
  const voiding = (path: string) => owner.post(`/api/v1/${path}/void`, { data: { reason: "Mal digitado" } });
  const first = [
    409,
    `El proveedor ya devolvió dinero por la compra F001-${bought.number}. El dueño debe anular ese reembolso primero.`,
  ];
  expect(await errorOf(await voiding(`supplier-payments/${paymentId}`))).toEqual(first);
  expect(await errorOf(await voiding(`purchases/${id}/credit-notes/${noteId}`))).toEqual(first);
  expect((await cancel(id)).status()).toBe(409);
  expect(await owed(id)).toBe("-1.80");

  expect((await cancelRefund(id, UNKNOWN)).status()).toBe(404);
  const another = await buy();
  expect((await cancelRefund(another.id, refundId)).status()).toBe(404);
  expect((await cancelRefund(id, refundId)).status()).toBe(200);
  expect(await errorOf(await cancelRefund(id, refundId))).toEqual([409, "Este reembolso ya está anulado."]);
  const after = await read(id);
  expect(after.payable.balance).toBe("-11.80");
  expect(after.refunds).toMatchObject([
    { id: refundId, amount: "10.00", voidedAt: expect.any(String), voidReason: "Mal digitado" },
  ]);
  expect((await audited(owner, refundId, "supplier_refund")).sort()).toEqual([
    "supplier_refund.registered",
    "supplier_refund.voided",
  ]);
  expect((await voiding(`supplier-payments/${paymentId}`)).status()).toBe(200);
  expect((await voiding(`purchases/${id}/credit-notes/${noteId}`)).status()).toBe(200);
  expect((await cancel(id)).status()).toBe(200);
  expect(await owed(id)).toBe("0.00");
});

test("what is left to give back still backs the refund", async ({ newClient }) => {
  const { owner, buy, giveBack, refunded, owed } = await setUp(newClient);
  const bought = await buy();
  await giveBack(bought, "5");
  const second = await giveBack(bought, "2");
  await refunded(bought.id, { amount: "11.8" });
  const response = await owner.post(`${setup.PATH}/${bought.id}/credit-notes/${second}/void`, {
    data: { reason: "Mal digitada" },
  });
  expect(response.status(), await response.text()).toBe(200);
  expect(await owed(bought.id)).toBe("0.00");
});

test("wrong data", async ({ newClient }) => {
  const { owner, buy, giveBack, refund } = await setUp(newClient);
  const bought = await buy();
  await giveBack(bought, "5");
  for (const data of [
    { amount: "0" },
    { amount: "-1" },
    { amount: "1.234" },
    { amount: undefined },
    { method: "retention" },
    { method: undefined },
    { refundedDate: "2026-02-30" },
    { refundedDate: daysAgo(-1) },
    { other: 1 },
  ]) {
    expect((await refund(bought.id, data)).status(), JSON.stringify(data)).toBe(400);
  }
  expect(await errorOf(await refund(bought.id, { refundedDate: daysAgo(4) }))).toEqual([
    409,
    "El reembolso no puede ser anterior a la compra.",
  ]);
  const keyless = await owner.post(`${setup.PATH}/${bought.id}/refunds`, { data: { method: "cash", amount: "1" } });
  expect(keyless.status()).toBe(400);
  expect((await refund(UNKNOWN)).status()).toBe(404);
  expect((await refund("x")).status()).toBe(400);
});

test("who may record and void it, and in which branch", async ({ newClient, newBranchClient }) => {
  const { tenantId, main, there, buy, giveBack, refund, refunded, cancelRefund } = await setUp(newClient);
  const [here, hidden] = [await buy(), await buy({ warehouseId: there })];
  await giveBack(here, "5");
  await giveBack(hidden, "5");
  const warehouse = await newBranchClient(tenantId, [main.id], "warehouse");
  const {
    refunds: [{ id: refundId }],
  } = await refunded(here.id, { amount: "1" }, warehouse);
  expect(await errorOf(await refund(hidden.id, {}, warehouse))).toEqual([404, "Compra no encontrada."]);
  const forbidden = [403, "No tienes permiso para hacer esto."];
  expect(await errorOf(await cancelRefund(here.id, refundId, warehouse))).toEqual(forbidden);
  for (const role of ["accountant", "sales"] as const) {
    const client = await newClient(tenantId, role);
    expect(await errorOf(await refund(here.id, {}, client))).toEqual(forbidden);
    expect(await errorOf(await cancelRefund(here.id, refundId, client))).toEqual(forbidden);
  }
  const { owner: stranger } = await createTwoBranches(newClient);
  expect((await refund(here.id, {}, stranger)).status()).toBe(404);
  expect((await cancelRefund(here.id, refundId, stranger)).status()).toBe(404);
});
