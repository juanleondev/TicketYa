import type { TicketSettings } from "@ticketya/shared";
import { expect, it } from "vitest";
import type { PrintableDocument } from "./document-print";
import { buildDocumentTicket } from "./document-ticket";

const document: PrintableDocument = {
  id: "0197f0e0-0000-7000-8000-000000000001",
  type: "factura",
  series: "F001",
  number: 12,
  issuedAt: "2026-12-30T15:04:00.000Z",
  issuer: { ruc: "20999999991", name: "Ferretería Prueba S.A.C.", address: "Av. Uno 1 · Miraflores, Lima, Lima" },
  customer: { docType: "ruc", docNumber: "20999999027", name: "Cliente S.A.", address: "Av. Dos 2" },
  lines: [
    { description: "Taladro", quantity: "2.0000", unitName: "Unidad", unitPrice: "1059.0000000", total: "2118.00" },
    { description: "Cable", quantity: "0.3330", unitName: "Metro", unitPrice: "19.9999000", total: "6.66" },
  ],
  ...{ taxed: "1800.56", exempt: "0.00", unaffected: "0.00", igvPercentage: "18.00", igv: "324.10", total: "2124.66" },
  words: "SON DOS MIL CIENTO VEINTICUATRO CON 66/100 SOLES",
  hash: "abc=",
  qrText: "20999999991|01|F001|12|324.10|2124.66|2026-12-30|6|20999999027|abc=",
};
const settings: TicketSettings = {
  ...{ businessName: "Otro nombre", ruc: "20111111111", address: "Otra dirección", phone: "999888777" },
  ...{ ticketFooter: "Gracias", ticketWidth: "80", hasLogo: false },
} as TicketSettings;
const note = {
  ...{ series: "NV01", number: 7 },
  printInfo: { sellerName: "Rosa", paymentMethodNames: {}, change: null },
};
const plain = (text: string) => text.replace(/\u00a0/g, " ");

it("says what the document says, and not what the register has now", () => {
  const ticket = buildDocumentTicket(document, note, { settings, store: { address: "Tienda", phone: "014445555" } });
  expect(ticket).toMatchObject({
    ...{ width: "80", businessName: "Ferretería Prueba S.A.C.", ruc: "20999999991" },
    ...{ address: "Av. Uno 1 · Miraflores, Lima, Lima", phone: "014445555", footer: "Gracias" },
    ...{ title: "Factura electrónica", number: "F001-12", hash: "abc=", qrText: document.qrText },
  });
  expect(Object.fromEntries(ticket.facts)).toMatchObject({
    ...{ Cliente: "Cliente S.A.", RUC: "20999999027", Dirección: "Av. Dos 2" },
    ...{ Moneda: "Soles", "Forma de pago": "Contado", Vendedor: "Rosa", Nota: "NV01-00000007" },
  });
  expect(ticket.items.map(({ detail, total }) => [plain(detail), plain(total)])).toEqual([
    ["2 Unidad x S/ 1,059.00", "S/ 2,118.00"],
    ["0.333 Metro x S/ 19.9999", "S/ 6.66"],
  ]);
  expect(ticket.amounts.map(([label, value]) => [label, plain(value)])).toEqual([
    ["Gravado", "S/ 1,800.56"],
    ["IGV (18 %)", "S/ 324.10"],
  ]);
  expect(plain(ticket.total)).toBe("S/ 2,124.66");
});

it("a boleta may have no customer, and lines without IGV", () => {
  const boleta = { ...document, type: "boleta" as const, series: "B001", customer: null, exempt: "5.00" };
  const ticket = buildDocumentTicket(boleta, { series: "NV01", number: 7 }, { settings });
  expect(ticket).toMatchObject({ title: "Boleta de venta electrónica", number: "B001-12", phone: "999888777" });
  expect(ticket.facts.map(([label]) => label)).not.toContain("RUC");
  expect(Object.fromEntries(ticket.facts).Cliente).toBe("Clientes varios");
  expect(ticket.amounts.map(([label]) => label)).toEqual(["Gravado", "Exonerado", "IGV (18 %)"]);
});
