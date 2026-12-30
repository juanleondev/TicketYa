import { expect, test } from "vitest";
import { countDifferent, describeDay, describeDifference, nameDifferent } from "./register-sale-differences";

type Difference = Parameters<typeof describeDifference>[0];
const document = { id: "d", type: "boleta", series: "B001", number: 7, status: "accepted", total: "10.00" } as const;
const about = (kind: Difference["kind"], more: Partial<Difference> = {}) => {
  const base = { delivery: null, problem: null, document: null, branchId: "b", registerTotal: "10.00" };
  return describeDifference({ kind, erpTotal: "10.00", ...base, ...more });
};

test("says where a sale that did not arrive is", () => {
  expect(about("not_arrived", { delivery: "pending" }).title).toBe("Todavía no llega al ERP");
  expect(about("not_arrived", { delivery: "review" }).help).toContain("Decídelo en TicketYa");
  expect(about("not_arrived", { delivery: "confirmed" }).help).toContain("ya no está");
});

test("says why a void or a document is missing", () => {
  expect(about("voided_in_registers", { delivery: "pending" }).help).toContain("todavía no llega");
  expect(about("voided_in_registers", { delivery: "confirmed", document }).help).toContain("B001-7 sigue vigente");
  expect(about("voided_in_registers", { problem: "Falta la serie." }).help).toBe("Falta la serie.");
  expect(about("no_document", { problem: "El RUC del cliente no es válido." }).help).toContain("RUC");
  expect(about("no_document", { branchId: null }).help).toContain("no está enlazada");
  expect(about("no_document", { document: { ...document, status: "rejected" } }).title).toContain("no tiene valor");
});

test("shows each total that is another", () => {
  const erp = about("other_total", { registerTotal: "11.00", document }).help;
  expect(erp).toMatch(/TicketYa es S\/\s11\.00 y en el ERP S\/\s10\.00\./);
  expect(about("other_total", { document: { ...document, total: "9.00" } }).help).toMatch(/comprobante S\/\s9\.00/);
});

test("counts each sale once", () => {
  expect(countDifferent([{ saleNoteId: "a" }, { saleNoteId: "a" }, { saleNoteId: "b" }])).toBe(2);
  expect(nameDifferent(1)).toBe("1 venta no coincide");
});

test("a day only matches when nothing of it is on its way", () => {
  expect(describeDay({ differences: 0, inProgress: 0 })).toBe("Coincide");
  expect(describeDay({ differences: 0, inProgress: 2 })).toBe("2 ventas en proceso");
  expect(describeDay({ differences: 1, inProgress: 2 })).toBe("1 venta no coincide");
});
