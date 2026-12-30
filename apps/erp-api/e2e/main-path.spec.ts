import { randomUUID } from "node:crypto";
import type { APIRequestContext, APIResponse } from "@playwright/test";
import { toLimaDateString } from "@ticketya/shared";
import { type Business, expect, openErp, test } from "./ticketya";

/**
 * A day of a business with two branches, through both products: what was bought, moved and sold must
 * match in each branch and in total. Each area has its own spec for its rules; this one only checks
 * that they agree. A new kind of document adds its step and what it changes in `expected`.
 */
const PRICE = "25.00";

async function answer(response: APIResponse, status = 200) {
  expect(response.status(), await response.text()).toBe(status);
  return response.json();
}

const get = async (client: APIRequestContext, path: string) => answer(await client.get(`/api/v1/${path}`));
const post = async (client: APIRequestContext, path: string, data: object, status = 201) =>
  answer(await client.post(`/api/v1/${path}`, { data, headers: { "Idempotency-Key": randomUUID() } }), status);

/** The second store with its register, and a seller. The first one has them from the start. */
async function openSecondStore({ owner }: Business) {
  const { stores } = await get(owner.pos, "admin/stores");
  const { registers } = await get(owner.pos, "admin/registers");
  const { store } = await post(owner.pos, "admin/stores", { name: "Tienda Norte" });
  const { register } = await post(owner.pos, "admin/registers", {
    storeId: store.id,
    name: "Caja Norte",
    series: "NV02",
  });
  const { seller } = await post(owner.pos, "admin/sellers", { name: "Luis Soto", pin: "2580" });
  return { stores: [stores[0].id, store.id] as const, registers: [registers[0], register], sellerId: seller.id };
}

test("what is bought, moved, sold, sent, returned and voided matches in both branches", async ({
  newBusiness,
  playwright,
}, info) => {
  test.setTimeout(120_000);
  const business = await newBusiness();
  const { erp, pos } = business.owner;
  const { stores, registers, sellerId } = await openSecondStore(business);
  await openErp(business);

  // Two branches, each one with its store, warehouse and series.
  const [first] = (await get(erp, "branches")).branches;
  await answer(await erp.patch(`/api/v1/branches/${first.id}`, { data: { storeId: stores[0] } }));
  await post(erp, "branches", {
    name: "Norte",
    establishmentCode: "0001",
    storeId: stores[1],
    address: "Av. Norte 200",
    ubigeo: "150102",
  });
  const { branches } = await get(erp, "branches");
  const { warehouses } = await get(erp, "warehouses");
  const [main, north] = branches.map((branch: { id: string; storeId: string }) => ({
    ...branch,
    warehouseId: warehouses.find((row: { branchId: string }) => row.branchId === branch.id).id,
  }));
  expect([main.storeId, north.storeId]).toEqual(stores);

  const { units } = await get(erp, "units");
  const unitId = units.find((unit: { sunatCode: string }) => unit.sunatCode === "NIU").id;
  const { product } = await post(erp, "products", { name: "Martillo de uña", sku: "MAR-16", unitId, listPrice: PRICE });
  const addParty = async (data: object) => (await post(erp, "parties", { docType: "ruc", ...data })).party;
  const supplier = await addParty({ docNumber: "20999999027", name: "Importadora Prueba S.A.", isSupplier: true });
  const customer = await addParty({ docNumber: "20999999019", name: "Constructora Prueba S.A.C.", isCustomer: true });

  const expected = { main: 0, north: 0 };
  const expectStock = async () => {
    const { quantity, warehouses: rows } = await get(erp, `stock/${product.id}`);
    const of = (id: string) =>
      Number(rows.find((row: { warehouseId: string }) => row.warehouseId === id)?.quantity ?? 0);
    expect({ main: of(main.warehouseId), north: of(north.warehouseId) }).toEqual(expected);
    expect(Number(quantity)).toBe(expected.main + expected.north);
  };
  const kardex = async (branchId: string) =>
    (await get(erp, `stock/movements?productId=${product.id}&branchId=${branchId}`)).movements
      .map(({ reason, quantity, balance }: Record<string, string>) => [reason, Number(quantity), Number(balance)])
      .reverse();

  await test.step("the main branch buys 100", async () => {
    const { purchase } = await post(erp, "purchases", {
      draft: false,
      warehouseId: main.warehouseId,
      supplierId: supplier.id,
      series: "F001",
      number: "77",
      issueDate: toLimaDateString(new Date()),
      lines: [{ productId: product.id, quantity: "100", unitCost: "10" }],
    });
    expect(purchase).toMatchObject({ status: "registered", total: "1180.00" });
    expected.main += 100;
    await expectStock();
  });

  await test.step("and sends 40 to the other one, which receives them", async () => {
    const { transfer } = await post(erp, "stock-transfers", {
      fromWarehouseId: main.warehouseId,
      toWarehouseId: north.warehouseId,
      lines: [{ productId: product.id, quantity: "40" }],
    });
    expected.main -= 40;
    await expectStock();
    const lines = transfer.lines.map(({ id, quantity }: { id: string; quantity: string }) => ({
      id,
      receivedQuantity: quantity,
    }));
    await post(erp, `stock-transfers/${transfer.id}/receive`, { lines }, 200);
    expected.north += 40;
    await expectStock();
  });

  /** What a register of TicketYa does with its own token. */
  const openRegister = async (index: 0 | 1) => {
    const { id: registerId, series } = registers[index];
    const { deviceToken } = await post(pos, `admin/registers/${registerId}/activate`, {}, 200);
    const register = await playwright.request.newContext({
      baseURL: info.config.metadata.ticketyaUrl,
      extraHTTPHeaders: { Authorization: `Bearer ${deviceToken}` },
    });
    const findProduct = async () =>
      (await get(register, "pos/catalog?cursor=0&limit=1000")).products.find(
        (row: { externalId: string }) => row.externalId === product.id,
      );
    await expect.poll(findProduct, { timeout: 30_000 }).toMatchObject({ price: 2500, active: true });
    const { id: productId } = await findProduct();
    const { paymentMethods, documents } = await get(register, "pos/bootstrap");
    expect(documents).toEqual({ default: null });
    /** With a boleta. Returns the id of the sale. */
    const sell = async (number: number, quantity: number): Promise<string> => {
      const amount = quantity * 2500;
      const note = {
        ...{ id: randomUUID(), storeId: stores[index], registerId, series, number, sellerId },
        requestedDocument: "boleta",
        items: [{ id: randomUUID(), productId, description: product.name, quantity, unitPrice: 2500, discount: 0 }],
        payments: [{ id: randomUUID(), paymentMethodId: paymentMethods[0].id, amount }],
        issuedAt: new Date().toISOString(),
      };
      expect(await post(register, "pos/sale-notes", { saleNotes: [note] }, 200)).toMatchObject({
        accepted: [note.id],
        rejected: [],
      });
      return note.id;
    };
    return { sell, close: () => register.dispose() };
  };
  /** Series, number and total of each document of a branch, in the order they were issued. */
  const documentsOf = async (branchId: string) =>
    (await get(erp, `sales-documents?branchId=${branchId}`)).documents
      .map(({ series, number, total }: Record<string, unknown>) => [series, number, total])
      .reverse();
  const allDelivered = () =>
    expect
      .poll(async () => (await get(pos, "admin/erp-deliveries?view=pending")).deliveries, { timeout: 30_000 })
      .toEqual([]);

  let voidedSaleId = "";
  await test.step("each register sells at the price of the ERP, with a boleta", async () => {
    // 409: a copy is already running.
    await expect
      .poll(async () => (await pos.put("/api/v1/admin/connectors/erp")).status(), { timeout: 30_000 })
      .toBe(200);
    // They take the stock of their branch by themselves, and then the ERP issues the boleta, which takes nothing else.
    const first = await openRegister(0);
    await first.sell(1, 2);
    await first.close();
    expected.main -= 2;
    await expect(expectStock).toPass({ timeout: 30_000 });
    await expect.poll(() => documentsOf(main.id), { timeout: 30_000 }).toEqual([["B001", 1, "50.00"]]);

    const second = await openRegister(1);
    await second.sell(1, 3);
    expected.north -= 3;
    await expect.poll(() => documentsOf(north.id), { timeout: 30_000 }).toEqual([["B002", 1, "75.00"]]);
    voidedSaleId = await second.sell(2, 4);
    await second.close();
    expected.north -= 4;
    await expect.poll(async () => (await documentsOf(north.id))[1], { timeout: 30_000 }).toEqual(["B002", 2, "100.00"]);
    await expectStock();
    await allDelivered();
  });

  const registerSale = async (id: string) =>
    (await get(erp, "register-sales")).sales.find((row: { saleNoteId: string }) => row.saleNoteId === id);
  await test.step("the owner voids one of them: its credit note goes out by itself and the goods come back", async () => {
    await expect
      .poll(async () => (await registerSale(voidedSaleId))?.document?.status, { timeout: 30_000 })
      .toBe("accepted");
    await post(pos, `admin/sale-notes/${voidedSaleId}/void`, { reason: "El cliente se arrepintió" }, 200);
    await expect.poll(async () => (await registerSale(voidedSaleId)).status, { timeout: 30_000 }).toBe("voided");
    expect((await documentsOf(north.id))[2]).toEqual(["BC02", 1, "100.00"]);
    expected.north += 4;
    await expect(expectStock).toPass({ timeout: 30_000 });
    await allDelivered();
  });

  const issue = async (branchId: string, type: string, quantity: string, customerId: string | null = null) => {
    const { document } = await post(erp, "sales-documents", {
      branchId,
      type,
      customerId,
      lines: [{ productId: product.id, quantity, unitPrice: PRICE }],
      payment: { condition: "cash", payments: [{ method: "cash" }] },
    });
    return document;
  };

  const status = (id: string, value: string) =>
    expect.poll(async () => (await get(erp, `sales-documents/${id}`)).document.status, { timeout: 30_000 }).toBe(value);

  let facturaId = "";
  let boletaId = "";
  await test.step("the office issues a factura in one branch and boletas in the other", async () => {
    const factura = await issue(main.id, "factura", "10", customer.id);
    facturaId = factura.id;
    expect(factura).toMatchObject({
      ...{ series: "F001", number: 1, taxed: "211.86", igv: "38.14", total: "250.00" },
      issuer: { establishmentCode: "0000" },
    });
    expected.main -= 10;
    await expectStock();
    const boleta = { series: "B002", taxed: "105.93", igv: "19.07", total: "125.00" };
    for (const number of [3, 4]) {
      const issued = await issue(north.id, "boleta", "5");
      boletaId = issued.id;
      expect(issued).toMatchObject({
        ...{ ...boleta, number },
        issuer: { establishmentCode: "0001" },
      });
      expected.north -= 5;
      await expectStock();
    }
  });

  await test.step("the other branch sends 6 with a guide, and its factura takes nothing else", async () => {
    const { guide } = await post(erp, "despatch-guides", {
      branchId: north.id,
      recipientId: customer.id,
      reason: { kind: "sale" },
      transportDate: toLimaDateString(new Date()),
      transport: {
        kind: "private",
        plate: "ABC123",
        driver: {
          ...{ idType: "dni", idNumber: "87654321", licence: "Q87654321" },
          ...{ firstNames: "Luis", lastNames: "Prueba" },
        },
      },
      grossWeight: { value: "6" },
      packages: 1,
      destination: { address: "Jr. Obra 5", ubigeo: "150101" },
      lines: [{ productId: product.id, quantity: "6" }],
    });
    expect(guide).toMatchObject({ series: "T002", number: 1, movesStock: true });
    expected.north -= 6;
    await expectStock();

    // SUNAT, which here is the fake, accepts it.
    await expect
      .poll(async () => (await get(erp, `despatch-guides/${guide.id}`)).guide.status, { timeout: 30_000 })
      .toBe("accepted");
    const { document } = await post(erp, "sales-documents", {
      branchId: north.id,
      type: "factura",
      customerId: customer.id,
      lines: [{ guide: { id: guide.id, position: 1 }, quantity: "6", unitPrice: PRICE }],
      payment: { condition: "cash", payments: [{ method: "cash" }] },
    });
    expect(document).toMatchObject({ series: "F002", number: 1, total: "150.00", guides: [{ id: guide.id }] });
    await expectStock();
  });

  await test.step("the customer returns 4 of the first factura, which come back once SUNAT accepts", async () => {
    await status(facturaId, "accepted");
    const { document: note } = await post(erp, `sales-documents/${facturaId}/credit-notes`, {
      ...{ reasonCode: "07", reason: "Devolvió una parte", returnsGoods: true },
      lines: [{ position: 1, quantity: "4" }],
    });
    expect(note).toMatchObject({ series: "FC01", number: 1, total: "100.00", credits: { id: facturaId } });
    await status(note.id, "accepted");
    expected.main += 4;
    await expect(expectStock).toPass({ timeout: 30_000 });
  });

  await test.step("the other branch voids its last boleta, which comes back once SUNAT voids it", async () => {
    await status(boletaId, "accepted");
    const reason = { reason: "Se cobró dos veces", notDelivered: true, goodsLeft: false };
    await post(erp, `sales-documents/${boletaId}/void`, reason);
    await expect
      .poll(async () => (await get(erp, `sales-documents/${boletaId}`)).document.void.status, { timeout: 30_000 })
      .toBe("processing");
    // SUNAT is asked for its answer a minute later: this does not wait for it.
    await post(erp, `sales-documents/${boletaId}/void/sending/retry`, {}, 202);
    await status(boletaId, "voided");
    expected.north += 5;
    await expect(expectStock).toPass({ timeout: 30_000 });
  });

  await test.step("each branch has its own documents and kardex", async () => {
    expect(await documentsOf(main.id)).toEqual([
      ["B001", 1, "50.00"],
      ["F001", 1, "250.00"],
      ["FC01", 1, "100.00"],
    ]);
    expect(await documentsOf(north.id)).toEqual([
      ["B002", 1, "75.00"],
      ["B002", 2, "100.00"],
      ["BC02", 1, "100.00"],
      ["B002", 3, "125.00"],
      ["B002", 4, "125.00"],
      ["F002", 1, "150.00"],
    ]);
    expect(await kardex(main.id)).toEqual([
      ["purchase", 100, 100],
      ["transfer_out", -40, 60],
      ["sale", -2, 58],
      ["sale", -10, 48],
      ["sale_return", 4, 52],
    ]);
    expect(await kardex(north.id)).toEqual([
      ["transfer_in", 40, 40],
      ["sale", -3, 37],
      ["sale", -4, 33],
      ["sale", 4, 37],
      ["sale", -5, 32],
      ["sale", -5, 27],
      ["sale", -6, 21],
      ["sale", 5, 26],
    ]);
    expect(expected).toEqual({ main: 52, north: 26 });
  });

  await test.step("the daily check finds the same register sales in TicketYa and in the ERP", async () => {
    // Without the void one, which neither side counts.
    const totals = { [main.id]: "50.00", [north.id]: "75.00", "": "125.00" };
    for (const [branchId, total] of Object.entries(totals)) {
      const side = { sales: branchId ? 1 : 2, total };
      const query = branchId && `?branchId=${branchId}`;
      expect(await get(erp, `register-sales/differences${query}`), query).toMatchObject({
        days: [{ registers: side, erp: side, differences: 0, inProgress: 0 }],
        differences: [],
        withoutBranch: 0,
      });
    }
  });
});
