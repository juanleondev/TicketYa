import { randomUUID } from "node:crypto";
import { toLimaDateString } from "@ticketya/shared";
import { type APIRequestContext, errorOf, expect, test } from "./helpers";
import { audited, type Data, daysAgo, NOW, PATH, post, send, setUp, UNKNOWN } from "./purchase-setup";

test.describe("register", () => {
  test("saves the purchase, the stock, the last cost and the debt together", async ({ newClient }) => {
    const { owner, main, here, supplier, nail, pipe, buy, stockOf, costOf, movements, debts } = await setUp(newClient);
    const data = {
      series: "f001",
      number: "00012",
      issueDate: daysAgo(3),
      receivedDate: daysAgo(1),
      paymentTermDays: 30,
      discount: "10",
      lines: [
        { productId: nail.id, quantity: "10", unitCost: "7.5" },
        { productId: pipe.id, quantity: "2.5", unitCost: "10", igvType: "exempt" },
      ],
    };
    const saved = await buy(data);
    expect(saved).toMatchObject({
      branchId: main.id,
      warehouseId: here,
      supplier: { id: supplier.id, name: supplier.name, docNumber: "20999999027" },
      status: "registered",
      documentType: "factura",
      series: "F001",
      number: "12",
      currency: "PEN",
      exchangeRate: null,
      discount: "10.00",
      igvRate: "18.00",
      base: "90.00",
      taxableBase: "67.50",
      igv: "12.15",
      total: "102.15",
      createdBy: "user-owner",
      registeredBy: "user-owner",
      voidedAt: null,
      lines: [
        {
          productName: "Clavo",
          productCode: "000001",
          unitCost: "7.5000000",
          netCostPen: "6.7500000",
          netCostUsd: null,
        },
        { productName: "Tubo", quantity: "2.5000", igvType: "exempt", netCostPen: "9.0000000" },
      ],
      payable: { dueDate: daysAgo(-27), amount: "102.15", balance: "102.15" },
    });
    expect(await (await owner.get(`${PATH}/${saved.id}`)).json()).toEqual({ purchase: saved });
    expect([await stockOf(nail.id), await stockOf(pipe.id)]).toEqual(["10.0000", "2.5000"]);
    expect(await costOf(nail.id)).toEqual(["6.7500000", null]);
    const moved = await movements();
    expect(moved).toHaveLength(2);
    for (const move of moved) {
      expect(move).toMatchObject({ reason: "purchase", sourceType: "purchase", sourceId: saved.id });
      expect(toLimaDateString(move.occurredAt)).toBe(daysAgo(1));
    }
    expect(await debts()).toMatchObject([{ reason: "purchase", sourceId: saved.id, amount: "102.15" }]);
    expect(await audited(owner, saved.id)).toEqual(["purchase.registered"]);
  });

  test("a paper without tax value owes what it says", async ({ newClient }) => {
    const { nail, buy } = await setUp(newClient);
    expect(await buy({ documentType: "other", series: null })).toMatchObject({
      base: "20.00",
      igv: "0.00",
      total: "20.00",
    });
    const lines = [{ productId: nail.id, quantity: "1", unitCost: "10", igvType: "taxed" }];
    expect(await buy({ documentType: "other", lines })).toMatchObject({ total: "11.80" });
  });

  test("takes the IGV printed on the document, when it only differs in the rounding", async ({ newClient }) => {
    const { owner, nail, purchase, buy } = await setUp(newClient);
    const lines = [{ productId: nail.id, quantity: "1", unitCost: "84.75" }];
    expect(await buy({ lines })).toMatchObject({ igv: "15.26", total: "100.01" });
    expect(await buy({ lines, igv: "15.25" })).toMatchObject({
      igv: "15.25",
      total: "100.00",
      payable: { amount: "100.00" },
    });
    expect(await errorOf(await send(owner, purchase({ lines, igv: "15.20" })))).toEqual([
      400,
      "El IGV del documento no coincide con el calculado, 15.26. Revisa cantidades y costos.",
    ]);
  });

  test("a discount of everything, as printed, leaves no cost", async ({ newClient }) => {
    const { nail, buy, costOf } = await setUp(newClient);
    await buy();
    for (const [quantity, unitCost, discount] of [
      ["3", "4.2372881", "12.71"],
      ["2", "8.4745763", "16.95"],
    ]) {
      const saved = await buy({ discount, lines: [{ productId: nail.id, quantity, unitCost }] });
      expect(saved).toMatchObject({
        total: "0.00",
        lines: [{ netCostPen: "0.0000000" }],
        payable: { balance: "0.00" },
      });
    }
    expect(await costOf(nail.id)).toEqual(["2.0000000", null]);
  });

  test("a service has a cost but no stock", async ({ newClient }) => {
    const { owner, addProduct, buy, cancel, costOf, movements } = await setUp(newClient);
    const unit = await post(owner, "units", { name: "Servicio de flete", sunatCode: "ZZ" });
    const freight = await addProduct("Flete", { unitId: unit.id });
    const saved = await buy({ lines: [{ productId: freight.id, quantity: "1", unitCost: "50" }] });
    expect([await movements(), await costOf(freight.id)]).toEqual([[], ["50.0000000", null]]);
    expect((await owner.delete(`/api/v1/products/${freight.id}`)).status()).toBe(409);
    expect((await cancel(saved.id)).status()).toBe(200);
    expect(await costOf(freight.id)).toEqual([null, null]);
  });

  test("in dollars stores its rate and the cost in both currencies", async ({ newClient }) => {
    const { owner, nail, purchase, buy, costOf, total } = await setUp(newClient);
    const lines = [{ productId: nail.id, quantity: "3", unitCost: "1.25" }];
    const usd = { currency: "USD", issueDate: daysAgo(1), lines };
    const missing = await errorOf(await send(owner, purchase(usd)));
    expect(missing).toEqual([409, expect.stringContaining("Falta el tipo de cambio")]);
    expect(await total()).toBe(0);

    await owner.put(`/api/v1/exchange-rates/${daysAgo(2)}`, { data: { buy: "3.7", sell: "3.752" } });
    const response = await (await send(owner, purchase(usd))).json();
    expect(response.notice).toContain("Se usa el último");
    expect(response.purchase).toMatchObject({
      currency: "USD",
      exchangeRate: "3.752",
      total: "4.43",
      lines: [{ netCostPen: "4.6900000", netCostUsd: "1.2500000" }],
      payable: { amount: "4.43" },
    });
    expect(await costOf(nail.id)).toEqual(["4.6900000", "1.2500000"]);
    // The rate agreed with the supplier wins. Another correction later changes nothing already saved.
    expect(await buy({ ...usd, exchangeRate: "3.8" })).toMatchObject({ exchangeRate: "3.800" });
    await owner.put(`/api/v1/exchange-rates/${daysAgo(2)}`, { data: { buy: "3", sell: "3" } });
    const { purchase: same } = await (await owner.get(`${PATH}/${response.purchase.id}`)).json();
    expect(same.exchangeRate).toBe("3.752");
  });

  test("the same document of a supplier is not saved twice", async ({ newClient }) => {
    const { owner, there, addSupplier, purchase, buy, cancel, total, stockOf, nail } = await setUp(newClient);
    const first = await buy({ number: "77" });
    const error = [409, "Este documento del proveedor ya está en otra compra o borrador."];
    for (const change of [{}, { series: "f001", number: "0077" }, { warehouseId: there }, { draft: true }]) {
      expect(await errorOf(await send(owner, purchase({ number: "77", ...change })))).toEqual(error);
    }
    expect(await stockOf(nail.id)).toBe("10.0000");
    // Another type, series or supplier is another document.
    await buy({ number: "77", documentType: "boleta" });
    await buy({ number: "77", series: "F002" });
    await buy({ number: "77", supplierId: (await addSupplier("20999999035", "Otro")).id });
    // Without a series too.
    await buy({ number: "9", documentType: "other", series: null });
    expect(await errorOf(await send(owner, purchase({ number: "9", documentType: "other", series: null })))).toEqual(
      error,
    );
    // Once void, it is typed again.
    expect((await cancel(first.id)).status()).toBe(200);
    await buy({ number: "77" });
    expect(await total()).toBe(6);
  });

  test("the same document sent at once by several people is saved once", async ({ newClient }) => {
    const { owner, purchase, stockOf, nail, debts } = await setUp(newClient);
    const data = purchase();
    const responses = await Promise.all([1, 2, 3, 4].map(() => send(owner, data)));
    expect(responses.map((response) => response.status()).sort()).toEqual([201, 409, 409, 409]);
    expect(await stockOf(nail.id)).toBe("10.0000");
    expect(await debts()).toHaveLength(1);
  });

  test("a repeated request gets the first answer", async ({ newClient }) => {
    const { owner, purchase, stockOf, nail } = await setUp(newClient);
    const [data, key] = [purchase(), randomUUID()];
    const [first, second] = [await send(owner, data, key), await send(owner, data, key)];
    expect(second.headers()["idempotency-replayed"]).toBe("true");
    expect(await second.json()).toEqual(await first.json());
    expect(await stockOf(nail.id)).toBe("10.0000");
    expect((await send(owner, { ...data, number: "999" }, key)).status()).toBe(422);
    expect((await owner.post(PATH, { data })).status()).toBe(400);
  });

  test("an error in one line leaves nothing", async ({ newClient }) => {
    const { owner, nail, purchase, stockOf, costOf, movements, debts, total } = await setUp(newClient);
    const good = { productId: nail.id, quantity: "1", unitCost: "1" };
    const lines = [good, { ...good, productId: UNKNOWN }];
    expect(await errorOf(await send(owner, purchase({ lines })))).toEqual([404, "Producto no encontrado."]);
    expect([await total(), await movements(), await debts()]).toEqual([0, [], []]);
    // The fourth one fails at the end, when the stock balance no longer fits in its column: the purchase, its
    // lines and its debt were already written.
    const lots = Array.from({ length: 300 }, () => ({ ...good, quantity: "9999999" }));
    for (const number of [1, 2, 3])
      expect((await send(owner, purchase({ lines: lots }))).status(), `${number}`).toBe(201);
    expect((await send(owner, purchase({ lines: lots.map((line) => ({ ...line, unitCost: "2" })) }))).status()).toBe(
      400,
    );
    expect([await total(), (await movements()).length, (await debts()).length]).toEqual([3, 900, 3]);
    expect(await stockOf(nail.id)).toBe("8999999100.0000");
    expect(await costOf(nail.id)).toEqual(["1.0000000", null]);
  });

  test("simultaneous purchases of the same products add up", async ({ newClient }) => {
    const { owner, nail, pipe, purchase, stockOf } = await setUp(newClient);
    const lines = [nail, pipe].map(({ id }) => ({ productId: id, quantity: "1.5", unitCost: "1" }));
    const all = Array.from({ length: 8 }, (_, i) => purchase({ lines: i % 2 ? lines : [...lines].reverse() }));
    const responses = await Promise.all(all.map((data) => send(owner, data)));
    expect(responses.map((response) => response.status())).toEqual(all.map(() => 201));
    expect([await stockOf(nail.id), await stockOf(pipe.id)]).toEqual(["12.0000", "12.0000"]);
  });

  test("rejects invalid data", async ({ newClient }) => {
    const { owner, here, nail, addProduct, purchase, total } = await setUp(newClient);
    const old = await addProduct("Viejo");
    await owner.patch(`/api/v1/products/${old.id}`, { data: { active: false } });
    const customer = await post(owner, "parties", {
      docType: "dni",
      docNumber: "12345678",
      name: "Rosa",
      isCustomer: true,
    });
    const line = { productId: nail.id, quantity: "1", unitCost: "1" };
    const field = (name: string): [number, string] => [400, `Dato inválido en "${name}".`];
    const bad: [Data, [number, string]][] = [
      [{ draft: undefined }, field("draft")],
      [{ warehouseId: undefined }, field("warehouseId")],
      [{ warehouseId: UNKNOWN }, [404, "Almacén no encontrado."]],
      [{ supplierId: null }, field("supplierId")],
      [{ supplierId: UNKNOWN }, [404, "Proveedor no encontrado."]],
      [{ supplierId: customer.id }, [400, '"Rosa" no está registrado como proveedor.']],
      [{ series: null }, field("series")],
      [{ number: null }, field("number")],
      [{ number: "1/2" }, field("number")],
      [{ issueDate: null }, field("issueDate")],
      [{ issueDate: "2026-02-30" }, field("issueDate")],
      [{ issueDate: daysAgo(-1) }, [400, "La fecha de emisión no puede ser futura."]],
      [{ issueDate: "0026-12-30" }, field("issueDate")],
      [{ receivedDate: "0026-12-30" }, field("receivedDate")],
      [{ issueDate: "2001-01-01" }, [409, "No hay una tasa de IGV para la fecha de emisión."]],
      [{ receivedDate: daysAgo(-1) }, [400, "La fecha de ingreso no puede ser futura."]],
      [{ paymentTermDays: -1 }, field("paymentTermDays")],
      [{ currency: "EUR" }, field("currency")],
      [{ exchangeRate: "3.7" }, field("exchangeRate")],
      [{ currency: "USD", exchangeRate: "37.5" }, field("exchangeRate")],
      [{ discount: "-1" }, field("discount")],
      [{ discount: "20.01" }, [400, "El descuento no puede ser mayor que el importe de los productos."]],
      [{ lines: [] }, field("lines")],
      [{ lines: [{ ...line, quantity: "0" }] }, field("lines.0.quantity")],
      [{ lines: [{ ...line, quantity: 1 }] }, field("lines.0.quantity")],
      [{ lines: [{ ...line, quantity: "1.00001" }] }, field("lines.0.quantity")],
      [{ lines: [line, { ...line, unitCost: null }] }, field("lines.1.unitCost")],
      [{ lines: [{ ...line, unitCost: "-1" }] }, field("lines.0.unitCost")],
      [{ lines: [{ ...line, productId: old.id }] }, [409, 'El producto "Viejo" está desactivado.']],
      // Calculated, never typed.
      [{ total: "1" }, [400, "Datos inválidos."]],
    ];
    for (const [change, error] of bad) {
      expect(await errorOf(await send(owner, purchase(change))), JSON.stringify(change)).toEqual(error);
    }
    expect(await total()).toBe(0);
    expect(here).toBeTruthy();
  });
});

test.describe("drafts", () => {
  test("are finished later, and move nothing until then", async ({ newClient }) => {
    const { owner, here, there, north, nail, pipe, purchase, stockOf, costOf, movements, debts } =
      await setUp(newClient);
    const response = await send(owner, { draft: true, warehouseId: here, lines: [] });
    expect(response.status()).toBe(201);
    const { purchase: draft } = await response.json();
    expect(draft).toMatchObject({
      status: "draft",
      supplier: null,
      number: null,
      total: null,
      lines: [],
      payable: null,
    });
    let { updatedAt } = draft;
    const put = (data: Data) => owner.put(`${PATH}/${draft.id}`, { data: { ...data, updatedAt } });

    const lines = [
      { productId: nail.id, quantity: "4" },
      { productId: pipe.id, quantity: "1", unitCost: "3" },
    ];
    const { purchase: half } = await (await put({ draft: true, warehouseId: there, lines })).json();
    updatedAt = half.updatedAt;
    expect(half).toMatchObject({
      branchId: north.id,
      lines: [{ unitCost: null, netCostPen: null }, { unitCost: "3.0000000" }],
    });
    expect(await errorOf(await put(purchase({ lines })))).toEqual([400, 'Dato inválido en "lines.0.unitCost".']);
    expect([await movements(), await debts(), await costOf(pipe.id)]).toEqual([[], [], [null, null]]);

    const final = purchase({ warehouseId: there, lines: [{ productId: nail.id, quantity: "4", unitCost: "5" }] });
    const done = await put(final);
    expect(done.status()).toBe(200);
    expect((await done.json()).purchase).toMatchObject({ id: draft.id, status: "registered", total: "23.60" });
    expect([await stockOf(nail.id, there), await stockOf(nail.id), await stockOf(pipe.id, there)]).toEqual([
      "4.0000",
      null,
      null,
    ]);
    expect(await audited(owner, draft.id)).toEqual(["purchase.registered", "purchase.updated", "purchase.drafted"]);
    // What was typed before is still in the audit log.
    const { entries } = await (await owner.get(`/api/v1/audit-log?entityId=${draft.id}`)).json();
    expect(entries[0].before.lines).toMatchObject([{ productName: "Clavo" }, { productName: "Tubo" }]);

    const error = [409, expect.stringContaining("ya está registrada")];
    expect(await errorOf(await put(final))).toEqual(error);
    expect(await errorOf(await put({ ...final, draft: true }))).toEqual(error);
  });

  test("what someone else saved meanwhile is not lost", async ({ newClient }) => {
    const { owner, nail, pipe, purchase, movements } = await setUp(newClient);
    const lines = [{ productId: nail.id, quantity: "1", unitCost: "1" }];
    const data = purchase({ lines });
    const { purchase: draft } = await (await send(owner, { ...data, draft: true })).json();
    const put = (change: Data) =>
      owner.put(`${PATH}/${draft.id}`, { data: { ...data, updatedAt: draft.updatedAt, ...change } });
    const more = [...lines, { productId: pipe.id, quantity: "1", unitCost: "1" }];
    const { purchase: theirs } = await (await put({ draft: true, lines: more })).json();
    expect(await errorOf(await put({}))).toEqual([
      409,
      "Alguien cambió este borrador mientras lo editabas. Vuelve a abrirlo para ver sus cambios.",
    ]);
    expect(await movements()).toEqual([]);
    expect((await (await owner.get(`${PATH}/${draft.id}`)).json()).purchase.lines).toHaveLength(2);
    expect((await put({ lines: more, updatedAt: theirs.updatedAt })).status()).toBe(200);
    expect(await errorOf(await put({ updatedAt: undefined }))).toEqual([400, 'Dato inválido en "updatedAt".']);
  });

  test("do not count as a use of what they mention", async ({ newClient }) => {
    const { owner, unit2, nail, supplier, purchase, buy } = await setUp(newClient);
    const { purchase: draft } = await (await send(owner, purchase({ draft: true }))).json();
    const product = `/api/v1/products/${nail.id}`;
    const party = `/api/v1/parties/${supplier.id}`;
    // Typed wrong, they can still be corrected, but not deleted while the draft needs them.
    expect((await owner.patch(product, { data: { unitId: unit2 } })).status()).toBe(200);
    const document = { docType: "ruc", docNumber: "20999999035" };
    expect((await owner.patch(party, { data: { document } })).status()).toBe(200);
    expect(await errorOf(await owner.delete(product))).toEqual([409, expect.stringContaining("borrador de compra")]);
    expect(await errorOf(await owner.delete(party))).toEqual([409, expect.stringContaining("borrador de compra")]);
    await buy();
    expect((await owner.patch(product, { data: { unitId: nail.unit.id } })).status()).toBe(409);
    expect((await owner.patch(party, { data: { document: { ...document, docNumber: "20999999019" } } })).status()).toBe(
      409,
    );
    expect((await owner.delete(`${PATH}/${draft.id}`)).status()).toBe(200);
    expect(await errorOf(await owner.delete(product))).toEqual([409, expect.stringContaining("ya tiene movimientos")]);

    const other = await setUp(newClient);
    const path = await (await send(other.owner, other.purchase({ draft: true }))).json();
    await other.owner.delete(`${PATH}/${path.purchase.id}`);
    expect((await other.owner.delete(`/api/v1/products/${other.nail.id}`)).status()).toBe(200);
    expect((await other.owner.delete(`/api/v1/parties/${other.supplier.id}`)).status()).toBe(200);
  });

  test("registering one at once from two tabs counts once", async ({ newClient }) => {
    const { owner, nail, purchase, stockOf, debts } = await setUp(newClient);
    const data = purchase();
    const { purchase: draft } = await (await send(owner, { ...data, draft: true })).json();
    const responses = await Promise.all(
      [1, 2, 3].map(() => owner.put(`${PATH}/${draft.id}`, { data: { ...data, updatedAt: draft.updatedAt } })),
    );
    expect(responses.map((response) => response.status()).sort()).toEqual([200, 409, 409]);
    expect(await stockOf(nail.id)).toBe("10.0000");
    expect(await debts()).toHaveLength(1);
  });

  test("are soft-deleted", async ({ newClient }) => {
    const { owner, purchase, buy, total } = await setUp(newClient);
    const data = purchase({ draft: true });
    const { purchase: draft } = await (await send(owner, data)).json();
    const path = `${PATH}/${draft.id}`;
    expect(await (await owner.delete(path)).json()).toEqual({ ok: true });
    expect(await total()).toBe(0);
    const { purchase: gone } = await (await owner.get(path)).json();
    expect(gone).toMatchObject({
      number: data.number,
      deletedAt: expect.any(String),
      lines: [{ productName: "Clavo" }],
    });
    expect((await owner.delete(path)).status()).toBe(404);
    expect((await owner.put(path, { data: { ...data, updatedAt: draft.updatedAt } })).status()).toBe(404);
    expect((await owner.post(`${path}/void`, { data: { reason: "Error" } })).status()).toBe(404);
    // Its document can be typed again, and what is registered is not deleted.
    const saved = await buy({ number: data.number });
    expect(await errorOf(await owner.delete(`${PATH}/${saved.id}`))).toEqual([
      409,
      "Solo puedes eliminar un borrador. Una compra registrada se anula.",
    ]);
  });
});

test.describe("void", () => {
  test("undoes the stock and the debt, and keeps everything", async ({ newClient }) => {
    const { owner, here, nail, buy, cancel, stockOf, movements, debts } = await setUp(newClient);
    const saved = await buy();
    const response = await cancel(saved.id);
    expect(response.status()).toBe(200);
    const { purchase, shortages } = await response.json();
    expect(shortages).toEqual([]);
    expect(purchase).toEqual({
      ...saved,
      status: "void",
      updatedAt: expect.any(String),
      voidedAt: expect.any(String),
      voidedBy: "user-owner",
      voidReason: "Mal digitada",
      payable: { ...saved.payable, balance: "0.00" },
    });
    expect(await stockOf(nail.id, here)).toBe("0.0000");
    expect((await movements()).map((move) => move.quantity)).toEqual(["10.0000", "-10.0000"]);
    const [first, second] = await debts();
    expect([first?.amount, second?.amount, second?.balance]).toEqual(["23.60", "-23.60", "0.00"]);
    expect(second?.reversesId).toBe(first?.id);
    expect(await audited(owner, saved.id)).toEqual(["purchase.voided", "purchase.registered"]);
  });

  test("only once, with a reason, and never a draft", async ({ newClient }) => {
    const { owner, nail, purchase, buy, cancel, stockOf } = await setUp(newClient);
    const saved = await buy();
    for (const data of [{}, { reason: "  " }, { reason: "x".repeat(301) }]) {
      expect(await errorOf(await owner.post(`${PATH}/${saved.id}/void`, { data }))).toEqual([
        400,
        'Dato inválido en "reason".',
      ]);
    }
    const responses = await Promise.all([1, 2, 3].map(() => cancel(saved.id)));
    expect(responses.map((response) => response.status()).sort()).toEqual([200, 409, 409]);
    expect(await errorOf(await cancel(saved.id))).toEqual([409, "Esta compra ya está anulada."]);
    expect(await stockOf(nail.id)).toBe("0.0000");
    const { purchase: draft } = await (await send(owner, purchase({ draft: true }))).json();
    expect(await errorOf(await cancel(draft.id))).toEqual([409, "Es un borrador: elimínalo en lugar de anularlo."]);
    expect((await cancel(UNKNOWN)).status()).toBe(404);
  });

  test("works for a product deactivated since then", async ({ newClient }) => {
    const { owner, nail, buy, cancel, stockOf } = await setUp(newClient);
    const saved = await buy();
    await owner.patch(`/api/v1/products/${nail.id}`, { data: { active: false } });
    expect((await cancel(saved.id)).status()).toBe(200);
    expect(await stockOf(nail.id)).toBe("0.0000");
  });
});

test("the last cost is the one of the latest purchase that is not void", async ({ newClient }) => {
  const { nail, buy, cancel, costOf } = await setUp(newClient);
  const at = (days: number, unitCost: string, more: Data = {}) =>
    buy({ issueDate: daysAgo(days), lines: [{ productId: nail.id, quantity: "1", unitCost, ...more }] });
  const cost = async () => (await costOf(nail.id))[0];
  const first = await at(5, "2");
  const latest = await at(1, "3");
  expect(await cost()).toBe("3.0000000");
  // An old document typed late does not replace a newer cost, and free goods cost nothing to replace it with.
  const late = await at(3, "9");
  await at(0, "0");
  expect(await cost()).toBe("3.0000000");
  await cancel(latest.id);
  expect(await cost()).toBe("9.0000000");
  await cancel(late.id);
  expect(await cost()).toBe("2.0000000");
  // The same day, the one registered last; in one document, the last line.
  const lines = ["4", "5"].map((unitCost) => ({ productId: nail.id, quantity: "1", unitCost }));
  const sameDay = await buy({ issueDate: daysAgo(5), lines });
  expect(await cost()).toBe("5.0000000");
  await cancel(sameDay.id);
  await cancel(first.id);
  expect(await cost()).toBeNull();
});

test("list: filters, order and pages", async ({ newClient }) => {
  const { owner, main, north, there, supplier, addSupplier, purchase, buy, cancel } = await setUp(newClient);
  const other = await addSupplier("20999999035", "Otro");
  const a = await buy({ issueDate: daysAgo(4) });
  const b = await buy({ issueDate: daysAgo(2), warehouseId: there });
  const c = await buy({ issueDate: daysAgo(3), supplierId: other.id, number: "500" });
  await cancel(c.id);
  const { purchase: d } = await (await send(owner, purchase({ draft: true, issueDate: null }))).json();
  const ids = async (query = "") => {
    const response = await owner.get(`${PATH}${query}`);
    expect(response.status(), await response.text()).toBe(200);
    return (await response.json()).purchases.map((row: { id: string }) => row.id);
  };
  expect(await ids()).toEqual([d.id, b.id, c.id, a.id]);
  expect(await ids(`?branchId=${main.id}`)).toEqual([d.id, c.id, a.id]);
  expect(await ids(`?branchId=${north.id}`)).toEqual([b.id]);
  expect(await ids(`?supplierId=${supplier.id}&status=registered`)).toEqual([b.id, a.id]);
  expect(await ids("?currency=USD")).toEqual([]);
  expect(await ids("?status=draft")).toEqual([d.id]);
  expect(await ids("?status=void")).toEqual([c.id]);
  expect(await ids("?number=0500")).toEqual([c.id]);
  expect((await owner.get(`${PATH}?number=%C3%B1`)).status()).toBe(400);
  expect(await ids(`?from=${daysAgo(3)}&to=${daysAgo(2)}`)).toEqual([b.id, c.id]);
  expect(await ids("?pageSize=2&page=2")).toEqual([c.id, a.id]);
  const { lines: _l, payable: _p, creditNotes: _n, payments: _m, refunds: _r, ...summary } = a;
  expect((await (await owner.get(`${PATH}?pageSize=1&page=4`)).json()).purchases).toEqual([summary]);
  expect((await owner.get(`${PATH}?from=2026-02-02&to=2026-02-01`)).status()).toBe(400);
  expect((await owner.get(`${PATH}?status=x`)).status()).toBe(400);
});

test("list: finds a document as it is printed", async ({ newClient }) => {
  const { owner, buy } = await setUp(newClient);
  const invoice = await buy({ series: "F001", number: "123" });
  const sameNumber = await buy({ series: "E001", number: "123" });
  const own = await buy({ documentType: "other", series: null, number: "001-000123" });
  const ids = async (number: string) =>
    (await (await owner.get(PATH, { params: { number } })).json()).purchases
      .map((row: { id: string }) => row.id)
      .sort();
  expect(await ids("F001-00123")).toEqual([invoice.id]);
  expect(await ids("f001 - 123")).toEqual([invoice.id]);
  expect(await ids("F002-123")).toEqual([]);
  expect(await ids("123")).toEqual([invoice.id, sameNumber.id].sort());
  expect(await ids("001-000123")).toEqual([own.id]);
});

test("history of a product: each time it was bought, with IGV", async ({ newClient, newBranchClient }) => {
  const { owner, tenantId, main, north, there, supplier, addSupplier, nail, pipe, purchase, buy, cancel } =
    await setUp(newClient);
  const other = await addSupplier("20999999035", "Otro");
  const line = (unitCost: string, quantity = "10", productId = nail.id) => ({ productId, quantity, unitCost });
  const old = await buy({ issueDate: daysAgo(9), discount: "2", lines: [line("2"), line("2", "10", pipe.id)] });
  const usd = { currency: "USD", exchangeRate: "3.5", supplierId: other.id, warehouseId: there };
  const dollars = await buy({ ...usd, issueDate: daysAgo(3), lines: [line("1.25"), line("0", "1")] });
  const exempt = { ...line("3"), igvType: "exempt" };
  await buy({ issueDate: daysAgo(20), lines: [exempt] });
  await cancel((await buy({ issueDate: daysAgo(1) })).id);
  await send(owner, purchase({ draft: true }));
  const giveBack = async (quantity: string, number: string) => {
    const lines = [{ purchaseLineId: old.lines[0].id, quantity }];
    const data = { series: "FC01", number, issueDate: daysAgo(0), lines };
    const headers = { "Idempotency-Key": randomUUID() };
    const response = await owner.post(`${PATH}/${old.id}/credit-notes`, { data, headers });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).purchase.creditNotes.at(-1).id;
  };
  await giveBack("3", "1");
  await giveBack("1.5", "2");
  const wrong = await giveBack("2", "3");
  await owner.post(`${PATH}/${old.id}/credit-notes/${wrong}/void`, { data: { reason: "Mal digitada" } });

  const history = (query = "", client = owner) => client.get(`${PATH}/lines?productId=${nail.id}${query}`);
  const read = async (query = "", client = owner) => {
    const response = await history(query, client);
    expect(response.status(), await response.text()).toBe(200);
    return response.json();
  };
  const all = await read();
  expect(all).toMatchObject({
    total: 4,
    lines: [
      { quantity: "1.0000", costPen: "0.0000000", costUsd: "0.0000000" },
      { quantity: "10.0000", returned: "0.0000", costPen: "5.1625000", costUsd: "1.4750000" },
      { quantity: "10.0000", returned: "4.5000", costPen: "2.2420000", costUsd: null },
      { costPen: "3.0000000", costUsd: null },
    ],
  });
  expect(all.lines[1].purchase).toMatchObject({ id: dollars.id, supplier: { id: other.id }, issueDate: daysAgo(3) });
  expect(all.lines[2].purchase).toEqual({
    id: old.id,
    branchId: main.id,
    documentType: "factura",
    series: "F001",
    number: old.number,
    currency: "PEN",
    issueDate: daysAgo(9),
    supplier: { id: supplier.id, name: supplier.name, docNumber: "20999999027" },
  });
  expect((await read("&pageSize=1&page=3")).lines).toEqual([all.lines[2]]);
  expect(await read(`&branchId=${north.id}`)).toMatchObject({ total: 2 });

  const warehouse = await newBranchClient(tenantId, [main.id], "warehouse");
  expect((await read("", warehouse)).lines).toEqual(all.lines.slice(2));
  expect((await history(`&branchId=${north.id}`, warehouse)).status()).toBe(403);
  expect((await history("", await newClient(tenantId, "accountant"))).status()).toBe(200);
  expect((await history("", await newClient(tenantId, "sales"))).status()).toBe(403);
  expect(await read("", await newClient(randomUUID(), "owner"))).toMatchObject({ total: 0, lines: [] });
  expect((await owner.get(`${PATH}/lines`)).status()).toBe(400);
});

test("access: session, role, branch and tenant", async ({ newClient, newBranchClient, request }) => {
  const { owner, tenantId, main, north, here, there, purchase, buy } = await setUp(newClient);
  const mine = await buy();
  const { purchase: draft } = await (await send(owner, purchase({ draft: true, warehouseId: there }))).json();
  const theirs = await buy({ warehouseId: there });
  const reason = { data: { reason: "Prueba" } };
  const writes = (client: APIRequestContext, target: string, data: Data) =>
    Promise.all([
      send(client, data),
      client.put(`${PATH}/${target}`, { data: { ...data, updatedAt: NOW } }),
      client.delete(`${PATH}/${target}`),
      client.post(`${PATH}/${target}/void`, reason),
    ]).then((all) => all.map((response) => response.status()));
  const reads = (client: APIRequestContext, target: string) =>
    Promise.all([client.get(PATH), client.get(`${PATH}/${target}`)]).then((all) => all.map((r) => r.status()));

  expect(await writes(request, mine.id, purchase())).toEqual([401, 401, 401, 401]);
  expect(await reads(request, mine.id)).toEqual([401, 401]);
  const sales = await newClient(tenantId, "sales");
  expect(await writes(sales, mine.id, purchase())).toEqual([403, 403, 403, 403]);
  expect(await reads(sales, mine.id)).toEqual([403, 403]);
  const accountant = await newClient(tenantId, "accountant");
  expect(await writes(accountant, mine.id, purchase())).toEqual([403, 403, 403, 403]);
  expect(await reads(accountant, theirs.id)).toEqual([200, 200]);

  // The warehouse of one branch neither sees nor touches the other, and sees what its purchases cost.
  const warehouse = await newBranchClient(tenantId, [main.id], "warehouse");
  expect(await reads(warehouse, theirs.id)).toEqual([200, 404]);
  expect((await (await warehouse.get(PATH)).json()).purchases).toMatchObject([{ id: mine.id, total: "23.60" }]);
  expect((await warehouse.get(`${PATH}?branchId=${north.id}`)).status()).toBe(403);
  expect(await writes(warehouse, draft.id, purchase({ warehouseId: there }))).toEqual([403, 404, 404, 404]);
  await buy({ warehouseId: here }, warehouse);
  // Nor moves its own draft there.
  const { purchase: own } = await (await send(warehouse, purchase({ draft: true }))).json();
  expect(
    (
      await warehouse.put(`${PATH}/${own.id}`, {
        data: { ...purchase({ warehouseId: there }), updatedAt: own.updatedAt },
      })
    ).status(),
  ).toBe(403);
  const both = await newBranchClient(tenantId, [main.id], "warehouse", "accountant");
  expect(await reads(both, theirs.id)).toEqual([200, 200]);
  expect(await writes(both, theirs.id, purchase({ warehouseId: there }))).toEqual([403, 403, 403, 403]);
  expect((await (await newBranchClient(tenantId, [], "warehouse")).get(PATH)).status()).toBe(403);

  const stranger = await setUp(newClient);
  expect(await writes(stranger.owner, mine.id, purchase())).toEqual([404, 404, 404, 404]);
  expect(await reads(stranger.owner, mine.id)).toEqual([200, 404]);
  expect(await stranger.total()).toBe(0);
  expect((await send(stranger.owner, stranger.purchase({ warehouseId: here }))).status()).toBe(404);
});

test("says the IGV paid on top of each cost: last cost, movements and lines", async ({ newClient }) => {
  const { owner, nail, pipe, buy } = await setUp(newClient);
  const lines = [{ productId: nail.id, quantity: "10", unitCost: "2" }];
  const read = async (path: string) => (await owner.get(`/api/v1/${path}`)).json();
  const rateOf = async () => (await read(`products/${nail.id}`)).product.lastCostIgvRate;
  expect(await rateOf()).toBeNull();
  const paper = { documentType: "other", issueDate: daysAgo(3) };
  expect((await buy({ ...paper, lines })).lines[0]).toMatchObject({ igvType: "unaffected", igvRate: "0" });
  expect(await rateOf()).toBe("0");
  // At the same cost: each movement has the IGV of its own purchase.
  expect((await buy({ lines })).lines[0]).toMatchObject({ igvType: "taxed", igvRate: "18.00" });
  expect(await rateOf()).toBe("18.00");
  const { movements } = await read(`stock/movements?productId=${nail.id}`);
  expect(movements.map((row: Data) => [row.unitCost, row.unitCostIgvRate])).toEqual([
    ["2.0000000", "18.00"],
    ["2.0000000", "0"],
  ]);
  // A draft says the one it would have.
  const typed = [...lines, { productId: pipe.id, quantity: "1", unitCost: "1", igvType: "exempt" }];
  const rates = async (change: Data) =>
    (await buy({ draft: true, lines: typed, ...change })).lines.map((line: Data) => [line.igvType, line.igvRate]);
  expect(await rates({})).toEqual([
    [null, "18.00"],
    ["exempt", "0"],
  ]);
  expect(await rates(paper)).toEqual([
    [null, "0"],
    ["exempt", "0"],
  ]);
});
