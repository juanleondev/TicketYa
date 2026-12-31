import { expect, test } from "vitest";
import { describeAction, describeChanges } from "./audit-log";

test("names actions, and shows unknown ones as they come", () => {
  expect(describeAction("company.updated", "company")).toBe("Cambió · Empresa");
  expect(describeAction("collection.voided", "collection")).toBe("Anuló · Cobro");
  expect(describeAction("sales_void.created", "sales_void")).toBe("Pidió · Anulación de comprobante");
  expect(describeAction("stock.adjusted", "stock")).toBe("adjusted · stock");
});

const changes = (before: unknown, after: unknown, action = "company.updated") =>
  describeChanges({ action, before, after });

test("lists only the fields that changed", () => {
  const row = { id: "1", ruc: "20999999991", legalName: "Demo", updatedAt: "a" };
  expect(changes(row, { ...row, legalName: "Otra", updatedAt: "b" })).toEqual([
    { field: "Razón social", before: "Demo", after: "Otra" },
  ]);
  expect(changes(null, row)).toEqual([
    { field: "RUC", before: "—", after: "20999999991" },
    { field: "Razón social", before: "—", after: "Demo" },
  ]);
  expect(changes({ tags: ["a"], active: true }, { tags: ["b"], active: false })).toEqual([
    { field: "tags", before: '["a"]', after: '["b"]' },
    { field: "En uso", before: "Sí", after: "No" },
  ]);
  expect(changes(null, null)).toEqual([]);
  const line = { productName: "Tubo", productId: "1", quantity: "10.0000", igvType: null };
  expect(
    changes(
      { lines: [{ ...line, unitCost: null }], status: "draft" },
      {
        status: "registered",
        igvRate: "18.00",
        lines: [
          { ...line, igvType: "taxed", unitCost: "7.5000000" },
          line,
          { ...line, igvType: "exempt", unitCost: "3" },
        ],
      },
    ),
  ).toEqual([
    { field: "Productos", before: "10 × Tubo", after: "10 × Tubo a 8.85 con IGV; 10 × Tubo; 10 × Tubo a 3 (sin IGV)" },
    { field: "Estado", before: "Borrador", after: "Registrada" },
    { field: "IGV (%)", before: "—", after: "18.00" },
  ]);
  expect(changes(null, { lines: [{ ...line, unitCost: "7.5000000" }] })).toEqual([
    { field: "Productos", before: "—", after: "10 × Tubo a 7.5 más IGV" },
  ]);
});

test("shows a credit note of a supplier in words", () => {
  const note = { purchaseId: "1", purchase: "F001-12", lines: [{ productName: "Tubo", quantity: "2.5000" }] };
  expect(describeAction("supplier_credit_note.voided", "supplier_credit_note")).toBe(
    "Anuló · Nota de crédito de proveedor",
  );
  expect(changes(null, note)).toEqual([
    { field: "Compra", before: "—", after: "F001-12" },
    { field: "Productos", before: "—", after: "2.5 × Tubo" },
  ]);
});

test("says what was deleted or is back, though the row stays the same", () => {
  const row = { id: "1", percentage: "10.50", validFrom: "2027-01-01" };
  const deleted = { ...row, deletedAt: "2026-12-30T05:00:00Z" };
  expect(changes(row, deleted, "igv_rate.deleted")).toEqual([
    { field: "Porcentaje", before: "10.50", after: "—" },
    { field: "Vigente desde", before: "01/01/2027", after: "—" },
  ]);
  expect(changes(deleted, row, "igv_rate.restored")).toEqual([
    { field: "Porcentaje", before: "—", after: "10.50" },
    { field: "Vigente desde", before: "—", after: "01/01/2027" },
  ]);
});

test("names roles and branches", () => {
  const change = {
    action: "user_access.updated",
    before: { roles: ["sales"], branches: ["a", "x"], allBranches: false },
    after: { roles: ["owner", "accountant"], branches: "all", allBranches: true },
  };
  expect(describeChanges(change, { a: "Centro" })).toEqual([
    { field: "Roles", before: "Ventas", after: "Dueño, Contador" },
    { field: "Sucursales", before: "Centro, x", after: "Todas" },
  ]);
});

test("names the branch and the states of a sale, and shows the ones it does not know as they come", () => {
  const row = { branchId: "b1", type: "boleta", status: "pending", paymentCondition: "credit" };
  const after = { ...row, branchId: "b2", status: "new" };
  expect(describeChanges({ action: "x.updated", before: row, after }, { b1: "Norte" })).toEqual([
    { field: "Sucursal", before: "Norte", after: "b2" },
    { field: "Estado", before: "Por enviar a SUNAT", after: "new" },
  ]);
  expect(changes(null, row).map((change) => change.after)).toEqual([
    "b1",
    "Boleta",
    "Por enviar a SUNAT",
    "Al crédito",
  ]);
});

test("names what a product points to, its kind of IGV and its code", () => {
  const before = { code: 12, familyId: "f1", supplierId: "s1", igvType: "taxed" };
  const change = { action: "product.updated", before, after: { ...before, familyId: "f2", supplierId: null } };
  expect(describeChanges(change, { f1: "Fajas", f2: "Rodamientos", s1: "Importadora" })).toEqual([
    { field: "Familia", before: "Fajas", after: "Rodamientos" },
    { field: "Proveedor", before: "Importadora", after: "—" },
  ]);
  expect(changes(null, before).map(({ after }) => after)).toEqual(["000012", "f1", "s1", "Gravado"]);
});

test("what a new or deleted row does not point to is left out", () => {
  const row = { name: "Faja", brandId: null };
  const only = [{ field: "Nombre", before: "—", after: "Faja" }];
  expect(changes(null, row, "product.created")).toEqual(only);
  expect(changes(row, row, "product.deleted")).toEqual([{ field: "Nombre", before: "Faja", after: "—" }]);
});

test("a change to another row with the same name is still a change", () => {
  const change = { action: "product.updated", before: { supplierId: "s1" }, after: { supplierId: "s2" } };
  expect(describeChanges(change, { s1: "Importadora", s2: "Importadora" })).toEqual([
    { field: "Proveedor", before: "Importadora (s1)", after: "Importadora (s2)" },
  ]);
});

test("shows a collection with its documents", () => {
  const after = { customerId: "1", customer: "Ferretería", method: "retention", documents: "F001-2: 3.00" };
  expect(changes(null, after, "collection.registered").map(({ field, after }) => [field, after])).toEqual([
    ["Cliente", "Ferretería"],
    ["Medio de pago", "Retención"],
    ["Comprobantes", "F001-2: 3.00"],
  ]);
});

test("shows how the goods of a guide travel", () => {
  const show = (transport: object) => changes(null, { transport }, "despatch_guide.created")[0]?.after;
  const driver = { firstNames: "Luis", lastNames: "Prueba", idNumber: "87654321", licence: "Q87654321" };
  expect(show({ kind: "private", plate: "ABC123", driver })).toBe(
    "Privado: ABC123, Luis Prueba (87654321), licencia Q87654321",
  );
  expect(show({ kind: "private_light" })).toBe("Privado, en auto o moto");
  expect(show({ kind: "public", carrier: { ruc: "20999999001", name: "Transportes" } })).toBe(
    "Público: Transportes (20999999001)",
  );
});
