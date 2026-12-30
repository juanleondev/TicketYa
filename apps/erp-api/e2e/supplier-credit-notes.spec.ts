import { randomUUID } from "node:crypto";
import { toLimaDateString } from "@ticketya/shared";
import { type APIRequestContext, errorOf, expect, test } from "./helpers";
import { audited, type Data, daysAgo, PATH, setUp, UNKNOWN } from "./purchase-setup";

type Bought = { id: string; lines: { id: string }[] };
const DEBTS = "/api/v1/payables";
const today = daysAgo(0);

/** A credit note for `quantities` of each line of the purchase, with another number each time. */
let number = 0;
const note = (purchase: Bought, quantities: (string | null)[], change: Data = {}): Data => ({
  series: "FC01",
  number: String(++number),
  issueDate: today,
  lines: purchase.lines.flatMap(({ id }, index) =>
    quantities[index] ? [{ purchaseLineId: id, quantity: quantities[index] }] : [],
  ),
  ...change,
});
const giveBack = (client: APIRequestContext, id: string, data: Data, key: string = randomUUID()) =>
  client.post(`${PATH}/${id}/credit-notes`, { data, headers: { "Idempotency-Key": key } });
const undo = (client: APIRequestContext, id: string, noteId: string, data: Data = { reason: "Mal digitada" }) =>
  client.post(`${PATH}/${id}/credit-notes/${noteId}/void`, { data });
async function returned(client: APIRequestContext, purchase: Bought, quantities: (string | null)[], change?: Data) {
  const response = await giveBack(client, purchase.id, note(purchase, quantities, change));
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).purchase;
}

test.describe("register", () => {
  test("takes the goods out of the stock and off the debt, and keeps the last cost", async ({ newClient }) => {
    const { owner, nail, pipe, buy, stockOf, costOf, movements, debts } = await setUp(newClient);
    const bought = await buy({
      issueDate: daysAgo(5),
      receivedDate: daysAgo(4),
      discount: "10",
      lines: [
        { productId: nail.id, quantity: "10", unitCost: "7.5" },
        { productId: pipe.id, quantity: "2.5", unitCost: "10", igvType: "exempt" },
      ],
    });
    const response = await giveBack(
      owner,
      bought.id,
      note(bought, ["4", "0.5"], {
        series: "fc01",
        number: "00077",
        issueDate: daysAgo(2),
        returnedDate: daysAgo(3),
      }),
    );
    expect(response.status(), await response.text()).toBe(201);
    const { purchase, shortages } = await response.json();
    expect(shortages).toEqual([]);
    // 40% of the nails and 20% of the pipes, after the discount: 27.00 with IGV and 4.50 without.
    expect(purchase).toMatchObject({
      status: "registered",
      total: bought.total,
      lines: [{ returned: "4.0000" }, { returned: "0.5000" }],
      creditNotes: [
        {
          series: "FC01",
          number: "77",
          issueDate: daysAgo(2),
          returnedDate: daysAgo(3),
          base: "31.50",
          taxableBase: "27.00",
          igv: "4.86",
          total: "36.36",
          createdBy: "user-owner",
          voidedAt: null,
          lines: [
            { purchaseLineId: bought.lines[0].id, quantity: "4.0000" },
            { purchaseLineId: bought.lines[1].id, quantity: "0.5000" },
          ],
        },
      ],
      payable: { amount: "102.15", balance: "65.79" },
    });
    expect(await (await owner.get(`${PATH}/${bought.id}`)).json()).toEqual({ purchase });
    expect([await stockOf(nail.id), await stockOf(pipe.id)]).toEqual(["6.0000", "2.0000"]);
    expect(await costOf(nail.id)).toEqual(["6.7500000", null]);
    const [{ id }] = purchase.creditNotes;
    const out = (await movements()).filter((move) => move.reason === "purchase_return");
    expect(out).toHaveLength(2);
    for (const move of out) {
      expect(move).toMatchObject({ sourceType: "supplier_credit_note", sourceId: id });
      expect(toLimaDateString(move.occurredAt)).toBe(daysAgo(3));
    }
    expect(out.map((move) => move.unitCost).sort()).toEqual(["6.7500000", "9.0000000"]);
    expect((await debts())[1]).toMatchObject({ reason: "supplier_credit_note", sourceId: id, amount: "-36.36" });
    expect(await audited(owner, id, "supplier_credit_note")).toEqual(["supplier_credit_note.registered"]);
  });

  test("never more than what was bought and not returned yet", async ({ newClient }) => {
    const { owner, nail, buy, stockOf } = await setUp(newClient);
    const bought = await buy();
    expect(await errorOf(await giveBack(owner, bought.id, note(bought, ["10.0001"])))).toEqual([
      409,
      'No puedes devolver 10.0001 de "Clavo": quedan 10 por devolver.',
    ]);
    await returned(owner, bought, ["7.5"]);
    expect(await errorOf(await giveBack(owner, bought.id, note(bought, ["3"])))).toEqual([
      409,
      'No puedes devolver 3 de "Clavo": quedan 2.5 por devolver.',
    ]);
    // Several at once: only one of them fits.
    const all = await Promise.all([1, 2, 3].map(() => giveBack(owner, bought.id, note(bought, ["2"]))));
    expect(all.map((response) => response.status()).sort()).toEqual([201, 409, 409]);
    expect(await stockOf(nail.id)).toBe("0.5000");
  });

  test("returning everything in parts takes off exactly what was owed", async ({ newClient }) => {
    const { owner, nail, pipe, buy } = await setUp(newClient);
    const lines = [
      { productId: nail.id, quantity: "3", unitCost: "3.333" },
      { productId: pipe.id, quantity: "3", unitCost: "0.017" },
    ];
    // 0.02 more than calculated, as printed.
    const bought = await buy({ lines, discount: "0.01", igv: "1.83" });
    let purchase = bought;
    for (let part = 0; part < 3; part++) purchase = await returned(owner, bought, ["1", "1"]);
    expect(purchase.payable).toMatchObject({ amount: bought.total, balance: "0.00" });
  });

  test("the note says what its paper says, and the last one clears the debt", async ({ newClient }) => {
    const { owner, nail, pipe, buy } = await setUp(newClient);
    const nails = (quantity: string, unitCost: string, more: Data = {}) => ({
      ...{ productId: nail.id, quantity, unitCost },
      ...more,
    });
    const last = (purchase: { creditNotes: Data[] }) => purchase.creditNotes.at(-1);

    // Printed amounts, the same in both halves although they add up to a cent more.
    const halves = await buy({ lines: [nails("26", "22.52")] });
    const paper = { base: "292.76", igv: "52.70" };
    for (const balance of ["345.45", "0.00"]) {
      const saved = await returned(owner, halves, ["13"], paper);
      expect(last(saved)).toMatchObject({ ...paper, taxableBase: "292.76", total: "345.46" });
      expect(saved.payable.balance).toBe(balance);
    }

    // They add up to less, and a free unit stays.
    const units = await buy({ lines: [nails("2", "0.85"), nails("1", "0")] });
    await returned(owner, units, ["1"], { base: "0.85", igv: "0.15" });
    const paid = await returned(owner, units, ["1"], { base: "0.85", igv: "0.15" });
    expect(paid.payable).toMatchObject({ amount: "2.01", balance: "0.00" });
    expect((await returned(owner, units, [null, "1"])).payable.balance).toBe("0.00");

    // An IGV printed on goods that pay none.
    const exempt = await buy({ igv: "0.05", lines: [nails("10", "2", { igvType: "exempt" })] });
    expect(last(await returned(owner, exempt, ["4"]))).toMatchObject({ igv: "0.00", total: "8.00" });
    expect((await returned(owner, exempt, ["6"])).payable).toMatchObject({ amount: "20.05", balance: "0.00" });

    // Goods without IGV never give any back, whatever the others left. Voiding one of them changes only its own.
    const mixed = await buy({
      lines: [nails("4", "1.01"), { productId: pipe.id, quantity: "5", unitCost: "2", igvType: "exempt" }],
    });
    const [first] = (await returned(owner, mixed, ["2"])).creditNotes;
    await returned(owner, mixed, ["2"]);
    const all = await returned(owner, mixed, [null, "5"]);
    expect(last(all)).toMatchObject({ base: "10.00", taxableBase: "0.00", igv: "0.00", total: "10.00" });
    expect(all.payable.balance).toBe("0.00");
    const { purchase: open } = await (await undo(owner, mixed.id, first.id)).json();
    expect(Number(open.payable.balance)).toBeGreaterThan(0);
    expect((await returned(owner, mixed, ["2"])).payable.balance).toBe("0.00");

    const bought = await buy();
    expect(await errorOf(await giveBack(owner, bought.id, note(bought, ["3"], { base: "6.06" })))).toEqual([
      400,
      "El importe sin IGV de la nota no coincide con el calculado, 6.00. Revisa las cantidades.",
    ]);
    expect(await errorOf(await giveBack(owner, bought.id, note(bought, ["3"], { igv: "1.00" })))).toEqual([
      400,
      "El IGV de la nota no coincide con el calculado, 1.08. Revisa las cantidades.",
    ]);
  });

  test("in dollars, services and free goods", async ({ newClient }) => {
    const { owner, nail, add, addProduct, buy, movements, debts } = await setUp(newClient);
    const { units } = await (await owner.get("/api/v1/units")).json();
    const service =
      units.find((unit: { sunatCode: string }) => unit.sunatCode === "ZZ") ??
      (await add("units", { name: "Servicio", sunatCode: "ZZ" }));
    const freight = await addProduct("Flete", { unitId: service.id });
    const bought = await buy({
      currency: "USD",
      exchangeRate: "3.75",
      lines: [
        { productId: nail.id, quantity: "2", unitCost: "5" },
        { productId: freight.id, quantity: "1", unitCost: "10" },
        { productId: nail.id, quantity: "4", unitCost: "0" },
      ],
    });
    const free = await returned(owner, bought, [null, null, "4"]);
    expect(free.creditNotes[0]).toMatchObject({ total: "0.00" });
    expect(free.payable.balance).toBe("23.60");
    const rest = await returned(owner, bought, ["2", "1"]);
    expect(rest.payable).toMatchObject({ balance: "0.00" });
    const out = (await movements()).filter((move) => move.reason === "purchase_return");
    expect(out.map((move) => [move.quantity, move.unitCost])).toEqual([
      ["-4.0000", "0.0000000"],
      ["-2.0000", "18.7500000"],
    ]);
    expect((await debts()).map((debt) => debt.amount)).toEqual(["23.60", "0.00", "-23.60"]);
  });

  test("the same document is not saved twice, and a repeated request gets the first answer", async ({ newClient }) => {
    const { owner, addSupplier, buy, stockOf, nail } = await setUp(newClient);
    const bought = await buy();
    const data = note(bought, ["1"], { series: "F001", number: "12" });
    const key = randomUUID();
    const first = await giveBack(owner, bought.id, data, key);
    expect(first.status()).toBe(201);
    expect(await (await giveBack(owner, bought.id, data, key)).json()).toEqual(await first.json());
    const again = [409, "Esta nota de crédito del proveedor ya está registrada."];
    expect(await errorOf(await giveBack(owner, bought.id, { ...data, series: "f001", number: "0012" }))).toEqual(again);
    // Nor for another purchase of that supplier; another supplier may have the same number.
    const second = await buy();
    expect(
      await errorOf(await giveBack(owner, second.id, note(second, ["1"], { series: "F001", number: "12" }))),
    ).toEqual(again);
    const other = await addSupplier("20999999035", "Otro");
    const theirs = await buy({ supplierId: other.id });
    await returned(owner, theirs, ["1"], { series: "F001", number: "12" });
    expect(await stockOf(nail.id)).toBe("28.0000");
  });

  test("what was already sold follows the rule of the stock", async ({ newClient }) => {
    const { owner, main, nail, buy, stockOf, debts } = await setUp(newClient);
    const bought = await buy();
    const sale = await owner.post("/api/v1/sales-documents", {
      data: {
        branchId: main.id,
        type: "boleta",
        payment: { condition: "cash", payments: [{ method: "cash" }] },
        lines: [{ productId: nail.id, quantity: "8", unitPrice: "5" }],
      },
      headers: { "Idempotency-Key": randomUUID() },
    });
    expect(sale.status(), await sale.text()).toBe(201);
    const allow = (allowNegativeStock: boolean) => owner.patch("/api/v1/company", { data: { allowNegativeStock } });
    await allow(false);
    const [status, message] = await errorOf(await giveBack(owner, bought.id, note(bought, ["5"])));
    expect([status, message]).toEqual([409, expect.stringContaining('No hay stock suficiente de "Clavo"')]);
    // Nothing of it was left.
    const { purchase } = await (await owner.get(`${PATH}/${bought.id}`)).json();
    expect(purchase).toEqual(bought);
    expect(await debts()).toHaveLength(1);
    await allow(true);
    const response = await giveBack(owner, bought.id, note(bought, ["5"]));
    expect((await response.json()).shortages).toMatchObject([{ productId: nail.id, balance: "-3.0000" }]);
    expect(await stockOf(nail.id)).toBe("-3.0000");
  });

  test("rejects invalid data", async ({ newClient }) => {
    const { owner, purchase, buy, cancel, total } = await setUp(newClient);
    const bought = await buy({ issueDate: daysAgo(3), receivedDate: daysAgo(2) });
    const other = await buy();
    const line = { purchaseLineId: bought.lines[0].id, quantity: "1" };
    const post = async (change: Data) => errorOf(await giveBack(owner, bought.id, note(bought, ["1"], change)));
    for (const [change, field] of [
      [{ number: "" }, "number"],
      [{ number: null }, "number"],
      [{ series: "F 01" }, "series"],
      [{ issueDate: "2026-02-30" }, "issueDate"],
      [{ lines: [] }, "lines"],
      [{ lines: [line, line] }, "lines"],
      [{ lines: [{ ...line, quantity: "0" }] }, "lines.0.quantity"],
      [{ lines: [{ ...line, quantity: "-1" }] }, "lines.0.quantity"],
      [{ lines: [{ ...line, quantity: "1.00001" }] }, "lines.0.quantity"],
    ] as [Data, string][]) {
      const [status, message] = await post(change);
      expect([status, message], JSON.stringify(change)).toEqual([400, `Dato inválido en "${field}".`]);
    }
    expect(await post({ series: null })).toEqual([400, "Escribe la serie de la nota de crédito."]);
    expect(await post({ issueDate: daysAgo(-1) })).toEqual([400, "La fecha de emisión no puede ser futura."]);
    expect(await post({ issueDate: daysAgo(4) })).toEqual([
      400,
      "La nota de crédito no puede ser anterior a la compra.",
    ]);
    expect(await post({ returnedDate: daysAgo(-1) })).toEqual([400, "La fecha de devolución no puede ser futura."]);
    expect(await post({ returnedDate: daysAgo(3) })).toEqual([
      400,
      "La devolución no puede ser anterior al ingreso de los productos.",
    ]);
    const foreign = { purchaseLineId: other.lines[0].id, quantity: "1" };
    expect(await post({ lines: [line, foreign] })).toEqual([404, "Ese producto no es de esta compra."]);
    const noKey = await owner.post(`${PATH}/${bought.id}/credit-notes`, { data: note(bought, ["1"]) });
    expect(noKey.status()).toBe(400);
    expect((await giveBack(owner, UNKNOWN, note(bought, ["1"]))).status()).toBe(404);
    await cancel(other.id);
    expect(await errorOf(await giveBack(owner, other.id, note(other, ["1"])))).toEqual([
      409,
      "Esta compra está anulada.",
    ]);
    const draft = (
      await (
        await owner.post(PATH, { data: purchase({ draft: true }), headers: { "Idempotency-Key": randomUUID() } })
      ).json()
    ).purchase;
    expect(await errorOf(await giveBack(owner, draft.id, note(draft, ["1"])))).toEqual([
      409,
      "Es un borrador: todavía no hay nada que devolver.",
    ]);
    const saved = (await (await owner.get(`${PATH}/${bought.id}`)).json()).purchase;
    expect(saved.creditNotes).toEqual([]);
    expect(saved.payable.balance).toBe(saved.total);
    expect(await total()).toBe(3);
    // A paper without tax value has no series.
    const paper = await buy({ documentType: "other", series: null });
    await returned(owner, paper, ["1"], { series: null });
  });
});

test.describe("void", () => {
  test("brings back the goods and the debt, once, and keeps the note", async ({ newClient }) => {
    const { owner, nail, buy, stockOf, movements, debts } = await setUp(newClient);
    const bought = await buy();
    const [saved] = (await returned(owner, bought, ["4"])).creditNotes;
    for (const data of [{}, { reason: " " }]) {
      expect((await undo(owner, bought.id, saved.id, data)).status()).toBe(400);
    }
    const all = await Promise.all([1, 2, 3].map(() => undo(owner, bought.id, saved.id)));
    expect(all.map((response) => response.status()).sort()).toEqual([200, 409, 409]);
    expect(await errorOf(await undo(owner, bought.id, saved.id))).toEqual([
      409,
      "Esta nota de crédito ya está anulada.",
    ]);
    const { purchase } = await (await owner.get(`${PATH}/${bought.id}`)).json();
    expect(purchase).toMatchObject({ lines: [{ returned: "0.0000" }], payable: { balance: "23.60" } });
    expect(purchase.creditNotes).toEqual([
      { ...saved, voidedAt: expect.any(String), voidedBy: "user-owner", voidReason: "Mal digitada" },
    ]);
    expect(await stockOf(nail.id)).toBe("10.0000");
    expect((await movements()).map((move) => move.quantity)).toEqual(["10.0000", "-4.0000", "4.0000"]);
    expect((await debts()).map((debt) => debt.balance)).toEqual(["23.60", "14.16", "23.60"]);
    expect(await audited(owner, saved.id, "supplier_credit_note")).toEqual([
      "supplier_credit_note.voided",
      "supplier_credit_note.registered",
    ]);
    // It can be typed again, and then everything can be returned.
    const again = await returned(owner, bought, ["10"], { series: saved.series, number: saved.number });
    expect(again.payable.balance).toBe("0.00");
    expect((await undo(owner, bought.id, UNKNOWN)).status()).toBe(404);
    const other = await buy();
    expect((await undo(owner, other.id, again.creditNotes[1].id)).status()).toBe(404);
  });

  test("a purchase with credit notes is not void until they are, free goods too", async ({ newClient }) => {
    const { owner, nail, buy, cancel, stockOf } = await setUp(newClient);
    for (const unitCost of ["2", "0"]) {
      const bought = await buy({ lines: [{ productId: nail.id, quantity: "5", unitCost }] });
      const [saved] = (await returned(owner, bought, ["2"])).creditNotes;
      expect(await errorOf(await cancel(bought.id))).toEqual([
        409,
        "Esta compra tiene notas de crédito del proveedor. Anúlalas primero.",
      ]);
      expect((await undo(owner, bought.id, saved.id)).status()).toBe(200);
      const response = await cancel(bought.id);
      expect(response.status(), await response.text()).toBe(200);
      expect((await response.json()).purchase).toMatchObject({ status: "void", payable: { balance: "0.00" } });
      expect(await stockOf(nail.id)).toBe("0.0000");
      expect(await errorOf(await undo(owner, bought.id, saved.id))).toEqual([
        409,
        "Esta nota de crédito ya está anulada.",
      ]);
    }
  });

  test("works for a product deactivated since then, like the return", async ({ newClient }) => {
    const { owner, nail, buy, stockOf } = await setUp(newClient);
    const bought = await buy();
    await owner.patch(`/api/v1/products/${nail.id}`, { data: { active: false } });
    const [saved] = (await returned(owner, bought, ["4"])).creditNotes;
    expect(await stockOf(nail.id)).toBe("6.0000");
    expect((await undo(owner, bought.id, saved.id)).status()).toBe(200);
    expect(await stockOf(nail.id)).toBe("10.0000");
  });
});

test("payables: what is owed, the first to pay first", async ({ newClient }) => {
  const { owner, main, north, there, supplier, addSupplier, buy, cancel } = await setUp(newClient);
  const other = await addSupplier("20999999035", "Otro");
  const late = await buy({ paymentTermDays: 60 });
  const soon = await buy({ paymentTermDays: 5, supplierId: other.id });
  const dollars = await buy({ paymentTermDays: 30, warehouseId: there, currency: "USD", exchangeRate: "3.7" });
  const settled = await buy({ paymentTermDays: 1 });
  await returned(owner, settled, ["10"]);
  await cancel((await buy()).id);
  const list = async (query = "") => {
    const response = await owner.get(`${DEBTS}${query}`);
    expect(response.status(), await response.text()).toBe(200);
    return response.json();
  };
  const ids = async (query?: string) =>
    (await list(query)).payables.map((row: { purchase: { id: string } }) => row.purchase.id);
  expect(await ids()).toEqual([soon.id, dollars.id, late.id]);
  expect((await list()).payables[1]).toEqual({
    id: dollars.payable.id,
    branchId: north.id,
    supplier: { id: supplier.id, name: supplier.name, docNumber: "20999999027" },
    purchase: {
      id: dollars.id,
      documentType: "factura",
      series: "F001",
      number: dollars.number,
      issueDate: dollars.issueDate,
    },
    currency: "USD",
    dueDate: daysAgo(-30),
    amount: "23.60",
    balance: "23.60",
  });
  expect(await ids("?status=settled")).toEqual([settled.id]);
  expect(await ids("?status=all")).toEqual([settled.id, soon.id, dollars.id, late.id]);
  expect(await ids(`?branchId=${main.id}`)).toEqual([soon.id, late.id]);
  expect(await ids(`?supplierId=${other.id}`)).toEqual([soon.id]);
  expect(await ids("?currency=USD")).toEqual([dollars.id]);
  expect(await ids(`?dueTo=${daysAgo(-30)}`)).toEqual([soon.id, dollars.id]);
  const page = await list("?pageSize=2&page=2");
  expect(page).toMatchObject({ total: 3, payables: [{ purchase: { id: late.id } }], today: daysAgo(0) });
  // Of all the pages, and only of what the filters find.
  const totalsOf = async (query?: string) => (await list(query)).totals;
  const dollarTotals = { currency: "USD", balance: "23.60", overdue: "0.00" };
  const soles = { currency: "PEN", balance: "47.20", overdue: "0.00" };
  expect(page.totals).toEqual([soles, dollarTotals]);
  expect(await totalsOf("?currency=USD")).toEqual([dollarTotals]);
  expect(await totalsOf(`?supplierId=${other.id}`)).toEqual([{ ...soles, balance: "23.60" }]);
  expect(await totalsOf("?status=settled")).toEqual([{ ...soles, balance: "0.00" }]);
  const past = await buy({ issueDate: daysAgo(3), paymentTermDays: 2 });
  await buy({ issueDate: daysAgo(3), paymentTermDays: 3 });
  await returned(owner, past, ["4"]);
  expect(await ids("?status=overdue")).toEqual([past.id]);
  // Due yesterday, less what was returned. What is due today is not overdue yet.
  expect(await totalsOf(`?branchId=${main.id}`)).toEqual([{ currency: "PEN", balance: "84.96", overdue: "14.16" }]);
  expect((await owner.get(`${DEBTS}?status=x`)).status()).toBe(400);
  expect((await owner.get(`${DEBTS}?dueTo=0026-01-01`)).status()).toBe(400);
});

test("access: session, role, branch and tenant", async ({ newClient, newBranchClient, request }) => {
  const { owner, tenantId, main, north, there, buy } = await setUp(newClient);
  const mine = await buy();
  const theirs = await buy({ warehouseId: there });
  const [saved] = (await returned(owner, theirs, ["1"])).creditNotes;
  const statuses = async (client: APIRequestContext, target: Bought) => [
    (await giveBack(client, target.id, note(target, ["1"]))).status(),
    (await undo(client, target.id, saved.id)).status(),
    (await client.get(DEBTS)).status(),
  ];
  expect(await statuses(request, theirs)).toEqual([401, 401, 401]);
  expect(await statuses(await newClient(tenantId, "sales"), theirs)).toEqual([403, 403, 403]);
  expect(await statuses(await newClient(tenantId, "accountant"), theirs)).toEqual([403, 403, 200]);
  const warehouse = await newBranchClient(tenantId, [main.id], "warehouse");
  expect(await statuses(warehouse, theirs)).toEqual([404, 404, 200]);
  await returned(warehouse, mine, ["1"]);
  const { payables, totals } = await (await warehouse.get(DEBTS)).json();
  expect(totals).toEqual([{ currency: "PEN", balance: payables[0].balance, overdue: "0.00" }]);
  expect(payables.map((row: { branchId: string }) => row.branchId)).toEqual([main.id]);
  expect((await warehouse.get(`${DEBTS}?branchId=${north.id}`)).status()).toBe(403);
  const both = await newBranchClient(tenantId, [main.id], "warehouse", "accountant");
  expect(await statuses(both, theirs)).toEqual([403, 403, 200]);
  const stranger = await setUp(newClient);
  expect(await statuses(stranger.owner, theirs)).toEqual([404, 404, 200]);
  expect(await (await stranger.owner.get(DEBTS)).json()).toMatchObject({ total: 0, payables: [], totals: [] });
});

test("the kardex names the purchase and its credit note", async ({ newClient }) => {
  const { owner, buy, nail } = await setUp(newClient);
  const bought = await buy({ series: "F009", number: "77" });
  await returned(owner, bought, ["1"], { series: "FC01", number: "5" });
  const { movements } = await (await owner.get(`/api/v1/stock/movements?productId=${nail.id}`)).json();
  expect(movements.map(({ source }: { source: { document: object } }) => source.document)).toEqual([
    { type: "supplier_credit_note", series: "FC01", number: "5" },
    { type: "purchase", series: "F009", number: "77" },
  ]);
});
