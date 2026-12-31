import { randomUUID } from "node:crypto";
import { type APIRequestContext, createCompany, errorOf, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/products";
const UNKNOWN = "01900000-0000-7000-8000-00000000ffff";
type NewClient = Parameters<typeof createCompany>[0];

const save = (client: APIRequestContext, data: object, key: string = randomUUID()) =>
  client.post(PATH, { data, headers: { "Idempotency-Key": key } });

async function post(client: APIRequestContext, path: string, data: object) {
  const response = await client.post(`/api/v1/${path}`, { data, headers: { "Idempotency-Key": randomUUID() } });
  expect(response.status(), await response.text()).toBe(201);
  return Object.values(await response.json())[0] as { id: string; name: string } & Record<string, unknown>;
}

/** A company with one of each thing a product points to. */
async function setUp(newClient: NewClient) {
  const tenant = await createCompany(newClient);
  const { owner } = tenant;
  const { units } = await (await owner.get("/api/v1/units")).json();
  const unit = units.find((row: { sunatCode: string }) => row.sunatCode === "NIU");
  const meter = units.find((row: { sunatCode: string }) => row.sunatCode === "MTR");
  const family = await post(owner, "product-families", { name: "Tuberías" });
  const group = await post(owner, "product-groups", { familyId: family.id, name: "PVC" });
  const brand = await post(owner, "brands", { name: "Ñandú" });
  const supplier = await post(owner, "parties", {
    docType: "ruc",
    docNumber: "20999999027",
    name: "Importadora Prueba S.A.",
    isSupplier: true,
  });
  const add = (data: object = {}) => post(owner, "products", { name: "Producto", unitId: unit.id, ...data });
  return { ...tenant, unit, meter, family, group, brand, supplier, add };
}

const list = async (client: APIRequestContext, params: Record<string, string | number> = {}) =>
  (await client.get(PATH, { params })).json();
const names = async (client: APIRequestContext, params: Record<string, string | number> = {}) =>
  (await list(client, params)).products.map((row: { name: string }) => row.name);
const audited = async (owner: APIRequestContext, id: string) =>
  (await (await owner.get(`/api/v1/audit-log?entity=product&entityId=${id}`)).json()).entries;

test.describe("create", () => {
  test("a product with every field", async ({ newClient }) => {
    const { owner, unit, family, group, brand, supplier } = await setUp(newClient);
    const codes = { sku: "TUB-12", previousCode: "A 100", barcode: "7750000000012" };
    const plain = { ...codes, igvType: "exempt", sunatCode: "40171517" };
    const product = await post(owner, "products", {
      ...plain,
      name: '  Tubo   PVC 1/2" ',
      familyId: family.id,
      groupId: group.id,
      brandId: brand.id,
      unitId: unit.id,
      supplierId: supplier.id,
      listPrice: "4.5",
      minPrice: "4",
    });
    expect(product).toEqual({
      ...plain,
      id: expect.any(String),
      code: "000001",
      name: 'Tubo PVC 1/2"',
      family,
      group: { id: group.id, name: "PVC" },
      brand,
      unit,
      supplier: { id: supplier.id, name: supplier.name },
      listPrice: "4.50",
      minPrice: "4.00",
      active: true,
      lastCostPen: null,
      lastCostUsd: null,
      lastCostIgvRate: null,
      deletedAt: null,
    });
    expect(await (await owner.get(`${PATH}/${product.id.toUpperCase()}`)).json()).toEqual({ product });
    expect((await list(owner)).products).toEqual([product]);
    expect((await audited(owner, product.id)).map((entry: { action: string }) => entry.action)).toEqual([
      "product.created",
    ]);
  });

  test("only the description and the unit are needed; a group brings its family", async ({ newClient }) => {
    const { add, family, group } = await setUp(newClient);
    expect(await add({ sku: " ", barcode: "" })).toMatchObject({
      code: "000001",
      sku: null,
      previousCode: null,
      barcode: null,
      family: null,
      group: null,
      brand: null,
      supplier: null,
      igvType: "taxed",
      listPrice: null,
      minPrice: null,
      sunatCode: null,
    });
    expect(await add({ groupId: group.id })).toMatchObject({ code: "000002", family });
  });

  test("rejects invalid data", async ({ newClient }) => {
    const { owner, unit, group, add } = await setUp(newClient);
    const other = await post(owner, "product-families", { name: "Otra" });
    const customer = await post(owner, "parties", {
      docType: "dni",
      docNumber: "12345678",
      name: "Rosa",
      isCustomer: true,
    });
    const field = (name: string) => `Dato inválido en "${name}".`;
    const bad: [object, string][] = [
      [{ name: " " }, field("name")],
      [{ name: "x".repeat(301) }, field("name")],
      [{ unitId: undefined }, field("unitId")],
      [{ unitId: null }, field("unitId")],
      [{ sku: "x".repeat(65) }, field("sku")],
      [{ sku: 5 }, field("sku")],
      [{ igvType: "18" }, field("igvType")],
      [{ listPrice: 4.5 }, field("listPrice")],
      [{ listPrice: "4.555" }, field("listPrice")],
      [{ listPrice: "-1" }, field("listPrice")],
      [{ listPrice: "0.00" }, field("listPrice")],
      [{ minPrice: "1e3" }, field("minPrice")],
      [{ sunatCode: "1234567" }, field("sunatCode")],
      [{ listPrice: "9.99", minPrice: "10" }, "El precio mínimo no puede ser mayor que el precio de lista."],
      [{ familyId: other.id, groupId: group.id }, "El grupo no es de la familia elegida."],
      [{ familyId: null, groupId: group.id }, "El grupo no es de la familia elegida."],
      [{ supplierId: customer.id }, '"Rosa" no está registrado como proveedor.'],
      // Never typed: the cost comes from purchases and the code from the API.
      [{ lastCostPen: "1" }, "Datos inválidos."],
      [{ code: "000009" }, "Datos inválidos."],
    ];
    for (const [change, error] of bad) {
      const response = await save(owner, { name: "X", unitId: unit.id, ...change });
      expect(await errorOf(response), JSON.stringify(change)).toEqual([400, error]);
    }
    expect((await list(owner)).total).toBe(0);
    // A failed one does not use up a code.
    expect((await add()).code).toBe("000001");
  });

  test("points only to things of the same tenant that were not deleted", async ({ newClient }) => {
    const { owner, unit, brand } = await setUp(newClient);
    const foreign = await setUp(newClient);
    expect((await owner.delete(`/api/v1/brands/${brand.id}`)).status()).toBe(200);
    const cases: [object, string][] = [
      [{ brandId: brand.id }, "Marca no encontrada."],
      [{ brandId: foreign.brand.id }, "Marca no encontrada."],
      [{ familyId: foreign.family.id }, "Familia no encontrada."],
      [{ groupId: foreign.group.id }, "Grupo no encontrado."],
      [{ unitId: foreign.unit.id }, "Unidad no encontrada."],
      [{ supplierId: foreign.supplier.id }, "Proveedor no encontrado."],
      [{ supplierId: UNKNOWN }, "Proveedor no encontrado."],
    ];
    for (const [change, error] of cases) {
      const response = await save(owner, { name: "X", unitId: unit.id, ...change });
      expect(await errorOf(response)).toEqual([404, error]);
    }
  });

  test("codes are consecutive, also when many arrive together, and never reused", async ({ newClient }) => {
    const { owner, add } = await setUp(newClient);
    const created = await Promise.all(Array.from({ length: 12 }, () => add()));
    expect(created.map((row) => row.code).sort()).toEqual(
      Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(6, "0")),
    );
    const last = created.find((row) => row.code === "000012");
    expect((await owner.delete(`${PATH}/${last?.id}`)).status()).toBe(200);
    expect((await add()).code).toBe("000013");
  });

  test("a repeated request answers the same and writes once", async ({ newClient }) => {
    const { owner, unit } = await setUp(newClient);
    const key = randomUUID();
    const data = { name: "Una vez", unitId: unit.id };
    const responses = await Promise.all(Array.from({ length: 4 }, () => save(owner, data, key)));
    expect(responses.map((response) => response.status())).toEqual([201, 201, 201, 201]);
    expect(new Set(await Promise.all(responses.map((response) => response.text()))).size).toBe(1);
    expect((await list(owner)).total).toBe(1);
    expect((await save(owner, { ...data, name: "Otra" }, key)).status()).toBe(422);
    // Two products may be equal, so without a key a retry could not be told apart.
    expect((await owner.post(PATH, { data })).status()).toBe(400);
  });

  test("needs the company first", async ({ newClient }) => {
    const owner = await newClient(newTenantId(), "owner");
    expect((await save(owner, { name: "X", unitId: UNKNOWN })).status()).toBe(404);
  });
});

test.describe("codes are unique among active products", () => {
  for (const [field, message] of [
    ["sku", "Ya tienes un producto activo con ese código comercial."],
    ["barcode", "Ya tienes un producto activo con ese código de barras."],
  ] as const) {
    test(field, async ({ newClient }) => {
      const { owner, unit, add } = await setUp(newClient);
      const values = ["AB-1", "ab-1", " AB-1 ", "Ab-1"];
      const responses = await Promise.all(
        values.map((value) => save(owner, { name: "X", unitId: unit.id, [field]: value })),
      );
      expect(responses.map((response) => response.status()).sort()).toEqual([201, 409, 409, 409]);
      const bodies = await Promise.all(responses.map((response) => response.json()));
      expect(bodies.filter(({ error }) => error === message)).toHaveLength(3);
      const first = (await list(owner)).products[0];

      const second = await add({ [field]: "AB-2" });
      const patch = (id: string, data: object) => owner.patch(`${PATH}/${id}`, { data });
      expect(await errorOf(await patch(second.id, { [field]: "ab-1" }))).toEqual([409, message]);
      // A deactivated product gives its code to another one, and cannot come back while that one uses it.
      expect((await patch(first.id, { active: false })).status()).toBe(200);
      expect((await patch(second.id, { [field]: "ab-1" })).status()).toBe(200);
      expect(await errorOf(await patch(first.id, { active: true }))).toEqual([409, message]);
      expect((await patch(first.id, { active: true, [field]: null })).status()).toBe(200);
      // Another tenant may have the same one.
      await (await setUp(newClient)).add({ [field]: "AB-1" });
    });
  }
});

test.describe("update", () => {
  test("changes only what it receives, and leaves a trace", async ({ newClient }) => {
    const { owner, add, group, brand, family, meter } = await setUp(newClient);
    const product = await add({ sku: "A-1", listPrice: "10", groupId: group.id, brandId: brand.id });
    const patch = (data: object) => owner.patch(`${PATH}/${product.id}`, { data });
    const response = await patch({ name: "Nuevo nombre", listPrice: "12.3", unitId: meter.id, groupId: null });
    expect(response.status()).toBe(200);
    expect((await response.json()).product).toEqual({
      ...product,
      name: "Nuevo nombre",
      listPrice: "12.30",
      unit: meter,
      group: null,
      family,
    });
    expect(await names(owner, { q: "nuevo" })).toEqual(["Nuevo nombre"]);
    expect(await names(owner, { q: "producto" })).toEqual([]);
    expect(await names(owner, { q: "a1" })).toEqual(["Nuevo nombre"]);
    const [entry] = await audited(owner, product.id);
    expect(entry).toMatchObject({
      action: "product.updated",
      before: { name: "Producto", listPrice: "10.00" },
      after: { name: "Nuevo nombre", listPrice: "12.30" },
    });
    for (const data of [{}, { name: "" }, { unitId: null }, { lastCostUsd: "1" }, { active: "no" }]) {
      expect((await patch(data)).status()).toBe(400);
    }
    // Checked together with what the product already has.
    expect((await patch({ minPrice: "12.31" })).status()).toBe(400);
    expect((await patch({ minPrice: "12.3" })).status()).toBe(200);
    expect((await patch({ listPrice: "12" })).status()).toBe(400);
    expect((await patch({ listPrice: null })).status()).toBe(200);
  });

  test("a group always matches the family", async ({ newClient }) => {
    const { owner, add, group, family } = await setUp(newClient);
    const other = await post(owner, "product-families", { name: "Otra" });
    const product = await add({ groupId: group.id });
    const patch = (data: object) => owner.patch(`${PATH}/${product.id}`, { data });
    expect((await patch({ familyId: other.id })).status()).toBe(400);
    expect((await patch({ familyId: null })).status()).toBe(400);
    const moved = await patch({ familyId: other.id, groupId: null });
    expect((await moved.json()).product).toMatchObject({ family: other, group: null });
    expect((await (await patch({ groupId: group.id })).json()).product).toMatchObject({ family });
  });

  test("concurrent changes to different fields are all kept", async ({ newClient }) => {
    const { owner, add } = await setUp(newClient);
    const { id } = await add();
    const changes = { sku: "S", barcode: "B", previousCode: "P", listPrice: "5.00", igvType: "unaffected" };
    await Promise.all(
      Object.entries(changes).map(([key, value]) => owner.patch(`${PATH}/${id}`, { data: { [key]: value } })),
    );
    expect((await (await owner.get(`${PATH}/${id}`)).json()).product).toMatchObject(changes);
    for (const q of ["S", "B", "P"]) expect((await list(owner, { q })).total).toBe(1);
  });
});

test("deactivating hides it from lists; deleting also from there, but never by id", async ({ newClient }) => {
  const { owner, add } = await setUp(newClient);
  const product = await add({ sku: "A-1" });
  const url = `${PATH}/${product.id}`;
  expect((await owner.patch(url, { data: { active: false } })).status()).toBe(200);
  expect((await list(owner)).total).toBe(0);
  expect((await list(owner, { includeInactive: "true" })).products).toEqual([{ ...product, active: false }]);

  const deleted = await owner.delete(url);
  expect([deleted.status(), await deleted.json()]).toEqual([200, { ok: true }]);
  expect((await list(owner, { includeInactive: "true" })).total).toBe(0);
  const found = (await (await owner.get(url)).json()).product;
  expect(found).toEqual({ ...product, active: false, deletedAt: expect.any(String) });
  expect((await owner.delete(url)).status()).toBe(404);
  expect((await owner.patch(url, { data: { name: "X" } })).status()).toBe(404);
  const [entry] = await audited(owner, product.id);
  expect(entry).toMatchObject({ action: "product.deleted", after: { sku: "A-1", deletedBy: "user-owner" } });
  // Its codes are free again.
  await add({ sku: "A-1" });
});

test.describe("what a product uses", () => {
  test("cannot be deleted, until no product uses it", async ({ newClient }) => {
    const { owner, unit, family, group, brand, supplier, add } = await setUp(newClient);
    const product = await add({ groupId: group.id, brandId: brand.id, supplierId: supplier.id });
    await owner.patch(`${PATH}/${product.id}`, { data: { active: false } });
    const uses: [string, string, string][] = [
      ["product-groups", group.id, "No puedes eliminar el grupo porque tiene productos."],
      ["product-families", family.id, "No puedes eliminar la familia porque tiene grupos o productos."],
      ["brands", brand.id, "No puedes eliminar la marca porque tiene productos."],
      ["units", unit.id, "No puedes eliminar la unidad porque tiene productos."],
      ["parties", supplier.id, "No puedes eliminarlo porque es el proveedor habitual de uno o más productos."],
    ];
    for (const [path, id, error] of uses) {
      expect(await errorOf(await owner.delete(`/api/v1/${path}/${id}`))).toEqual([409, error]);
    }
    expect((await owner.delete(`${PATH}/${product.id}`)).status()).toBe(200);
    for (const [path, id] of uses) {
      expect((await owner.delete(`/api/v1/${path}/${id}`)).status(), path).toBe(200);
    }
    // The history still says what it was.
    const found = (await (await owner.get(`${PATH}/${product.id}`)).json()).product;
    expect(found).toMatchObject({ brand, family, unit, group: { name: "PVC" }, supplier: { id: supplier.id } });
  });

  test("the RUC of a supplier can be corrected while there are only products", async ({ newClient }) => {
    const { owner, supplier, add } = await setUp(newClient);
    await add({ supplierId: supplier.id });
    const document = { docType: "ruc", docNumber: "20999999035" };
    const response = await owner.patch(`/api/v1/parties/${supplier.id}`, { data: { document } });
    expect(response.status()).toBe(200);
    const customer = { isSupplier: false, isCustomer: true };
    expect(await errorOf(await owner.patch(`/api/v1/parties/${supplier.id}`, { data: customer }))).toEqual([
      409,
      "Es el proveedor habitual de uno o más productos: no puedes quitarlo de proveedores.",
    ]);
  });

  for (const [path, field] of [
    ["product-families", "familyId"],
    ["product-groups", "groupId"],
    ["brands", "brandId"],
    ["units", "unitId"],
    ["parties", "supplierId"],
  ] as const) {
    test(`${path}: not deleted while a product is being saved with it`, async ({ newClient }) => {
      const { owner, unit, add } = await setUp(newClient);
      for (let round = 0; round < 6; round++) {
        const extra =
          path === "product-groups"
            ? { familyId: (await post(owner, "product-families", { name: `F${round}` })).id }
            : path === "units"
              ? { sunatCode: "BX" }
              : path === "parties"
                ? { docType: "ruc", docNumber: "20999999035", isSupplier: true }
                : {};
        const { id } = await post(owner, path, { name: `Nuevo ${round}`, ...extra });
        // By turns: a new product, and one that changes.
        const saving =
          round % 2 === 0
            ? save(owner, { name: "X", unitId: unit.id, [field]: id })
            : owner.patch(`${PATH}/${(await add()).id}`, { data: { [field]: id } });
        const [saved, deleted] = await Promise.all([saving, owner.delete(`/api/v1/${path}/${id}`)]);
        // One of the two wins; never a product with something deleted.
        expect([
          [true, 409],
          [false, 200],
        ]).toContainEqual([saved.ok(), deleted.status()]);
        if (!saved.ok()) expect(saved.status()).toBe(404);
        // The next round needs the RUC again.
        if (saved.ok() && path === "parties") {
          await owner.delete(`${PATH}/${(await saved.json()).product.id}`);
          expect((await owner.delete(`/api/v1/parties/${id}`)).status()).toBe(200);
        }
      }
    });
  }
});

test.describe("search", () => {
  test("by words of the description, by brand and by any code", async ({ newClient }) => {
    const { owner, add, brand } = await setUp(newClient);
    await add({ name: 'Tubo PVC 1/2" agua fría', sku: "TUB-12/A", previousCode: "OLD.77", barcode: "7751234567890" });
    await add({ name: "Rodamiento rígido de bolas", sku: "6205-2RS", brandId: brand.id });
    await add({ name: "100% algodón", listPrice: "3" });
    await add({ name: "Cable 10 metros", sku: "REG10KILOS" });
    await add({ name: "Codo", sku: "COD-3/4", previousCode: "KIT-10MT" });
    const find = (q: string) => names(owner, { q });
    const [tube, bearing, cotton] = ['Tubo PVC 1/2" agua fría', "Rodamiento rígido de bolas", "100% algodón"];
    for (const q of ["AGUA tubo", "media pulgada", "fria pvc", "tub-12", "TUB12A", "old 77", "4567890", "000001"]) {
      expect(await find(q), q).toEqual([tube]);
    }
    for (const q of ["6205-2rs", "62052RS", "6205.2RS", "6205 rodam", "nandu", "ñandú bolas"]) {
      expect(await find(q), q).toEqual([bearing]);
    }
    expect(await find("100%")).toEqual([cotton]);
    for (const q of ["metros", "cable 10 metr", "10m cable", "cable 10 mts", "REG-10KILOS"]) {
      expect(await find(q), q).toEqual(["Cable 10 metros"]);
    }
    for (const q of ["COD-3/4", "COD.3/4", "COD3/4", "cod34", "KIT-10MT", "KIT10MT", "kit-10 mt"]) {
      expect(await find(q), q).toEqual(["Codo"]);
    }
    expect(await find("tubo bolas")).toEqual([]);
    expect(await find("nada")).toEqual([]);
    // Renaming a brand is seen at once.
    await owner.patch(`/api/v1/brands/${brand.id}`, { data: { name: "Cóndor" } });
    expect(await find("condor")).toEqual([bearing]);
    expect(await find("nandu")).toEqual([]);
    // Nothing to search with is not everything.
    expect(await names(owner, { q: "*" })).toEqual([]);
    await add({ name: "Código raro", sku: "***" });
    expect(await names(owner, { q: "***" })).toEqual(["Código raro"]);
  });

  test("an exact code comes first, and the rest in Spanish alphabetical order", async ({ newClient }) => {
    const { owner, add } = await setUp(newClient);
    await add({ name: "Abrazadera", sku: "ABR" });
    await add({ name: "Álamo 6205" });
    await add({ name: "ñu 6205" });
    await add({ name: "beta 6205" });
    await add({ name: "Zeta", sku: "6205" });
    await add({ name: "Omega", sku: "16205" });
    expect(await names(owner, { q: "6205" })).toEqual(["Zeta", "Álamo 6205", "beta 6205", "ñu 6205", "Omega"]);
    expect(await names(owner)).toEqual(["Abrazadera", "Álamo 6205", "beta 6205", "ñu 6205", "Omega", "Zeta"]);
    // The internal code goes after the ones people use.
    await add({ name: "Tornillo", sku: "1" });
    expect((await names(owner, { q: "1" })).slice(0, 2)).toEqual(["Tornillo", "Abrazadera"]);
  });

  test("filters and pages", async ({ newClient }) => {
    const { owner, add, family, group, brand, supplier } = await setUp(newClient);
    await add({ name: "A", familyId: family.id });
    await add({ name: "B", groupId: group.id, brandId: brand.id });
    await add({ name: "C", supplierId: supplier.id });
    expect(await names(owner, { familyId: family.id })).toEqual(["A", "B"]);
    expect(await names(owner, { groupId: group.id })).toEqual(["B"]);
    expect(await names(owner, { brandId: brand.id })).toEqual(["B"]);
    expect(await names(owner, { supplierId: supplier.id })).toEqual(["C"]);
    expect(await names(owner, { familyId: family.id, supplierId: supplier.id })).toEqual([]);
    expect(await list(owner, { page: 2, pageSize: 2 })).toMatchObject({ page: 2, total: 3, products: [{ name: "C" }] });
    for (const query of ["familyId=x", "pageSize=1000", "page=0", "includeInactive=1", `q=${"x".repeat(101)}`]) {
      expect((await owner.get(`${PATH}?${query}`)).status(), query).toBe(400);
    }
  });
});

test("each role: everyone reads, not everyone writes, and few see the cost", async ({ newClient, request }) => {
  const { tenantId, unit, add } = await setUp(newClient);
  const product = await add({ name: "Con costo" });
  const url = `${PATH}/${product.id}`;
  for (const response of [
    await request.get(PATH),
    await request.get(url),
    await request.post(PATH, { data: { name: "X", unitId: unit.id } }),
    await request.patch(url, { data: { name: "X" } }),
    await request.delete(url),
  ]) {
    expect(response.status()).toBe(401);
  }
  for (const [role, writes, seesCost] of [
    ["sales", false, false],
    ["warehouse", true, false],
    ["accountant", false, true],
    ["owner", true, true],
  ] as const) {
    const client = await newClient(tenantId, role);
    const created = await save(client, { name: role, unitId: unit.id });
    const changed = await client.patch(url, { data: { previousCode: role } });
    expect([created.status(), changed.status()]).toEqual(writes ? [201, 200] : [403, 403]);
    const bodies = [
      (await (await client.get(url)).json()).product,
      (await list(client, { q: "costo" })).products[0],
      ...(writes ? [(await created.json()).product, (await changed.json()).product] : []),
    ];
    for (const body of bodies) {
      for (const field of ["lastCostPen", "lastCostUsd", "lastCostIgvRate"]) {
        expect(field in body, `${role} ${field}`).toBe(seesCost);
      }
    }
    const mine = writes ? `${PATH}/${(await created.json()).product.id}` : url;
    expect((await client.delete(mine)).status()).toBe(writes ? 200 : 403);
  }
  const both = await newClient(tenantId, "sales", "accountant");
  expect((await (await both.get(url)).json()).product).toHaveProperty("lastCostPen");
});

test("another tenant neither sees nor changes a product", async ({ newClient }) => {
  const { owner, add } = await setUp(newClient);
  const { owner: stranger } = await setUp(newClient);
  const product = await add({ name: "Ajeno" });
  const url = `${PATH}/${product.id}`;
  expect((await list(stranger, { q: "ajeno" })).total).toBe(0);
  expect(await errorOf(await stranger.get(url))).toEqual([404, "Producto no encontrado."]);
  expect((await stranger.patch(url, { data: { name: "X" } })).status()).toBe(404);
  expect((await stranger.delete(url)).status()).toBe(404);
  expect((await owner.get(`${PATH}/${UNKNOWN}`)).status()).toBe(404);
  expect((await owner.get(`${PATH}/abc`)).status()).toBe(400);
  expect(await (await owner.get(url)).json()).toEqual({ product });
});
