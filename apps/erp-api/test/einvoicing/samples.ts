import type { GuideRequestInput } from "../../src/einvoicing/guide";
import type { IssueRequestInput, VoidRequestInput } from "../../src/einvoicing/request";

type Factura = Extract<IssueRequestInput, { type: "factura" }>;
type Boleta = Extract<IssueRequestInput, { type: "boleta" }>;
type CreditNote = Extract<IssueRequestInput, { type: "credit_note" }>;
type Line = Factura["lines"][number];

/** SUNAT's test RUC. */
export const RUC = "20000000001";

export const issuer = {
  ruc: RUC,
  legalName: "EMPRESA DE PRUEBA S.A.C.",
  tradeName: "Ferretería <Ñandú> & Hijos",
  address: "AV. DE PRUEBA 123",
  ubigeo: "150101",
  establishmentCode: "0001",
};
const company = { idType: "ruc", idNumber: "20000000002", name: "CLIENTE DE PRUEBA S.R.L.", address: null } as const;
export const person = { idType: "dni", idNumber: "00000001", name: "PERSONA DE PRUEBA", address: null } as const;

/** Two drills at S/ 59.00 each, with IGV. */
export const drill: Line = {
  code: "TAL-1",
  sunatCode: null,
  description: "Taladro",
  unit: "NIU",
  quantity: "2.0000",
  igvTreatment: "taxed",
  unitValue: "50.0000000",
  unitPrice: "59.0000000",
  discount: "0.00",
  value: "100.00",
  igv: "18.00",
};

const common = {
  issuer,
  number: 1,
  issueDate: "2026-12-30",
  issueTime: "10:15:00",
  currency: "PEN",
  igvPercentage: "18.00",
  lines: [drill],
  totals: { taxed: "100.00", exempt: "0.00", unaffected: "0.00", free: "0.00", igv: "18.00", total: "118.00" },
  guides: [],
} as const;

export const factura = (changes: Partial<Factura> = {}): Factura => ({
  ...common,
  lines: [drill],
  guides: [],
  type: "factura",
  series: "F001",
  customer: company,
  payment: { kind: "cash" },
  detraction: null,
  ...changes,
});

export const boleta = (changes: Partial<Boleta> = {}): Boleta => ({
  ...common,
  lines: [drill],
  guides: [],
  type: "boleta",
  series: "B001",
  customer: null,
  ...changes,
});

export const creditNote = (changes: Partial<CreditNote> = {}): CreditNote => ({
  ...common,
  lines: [drill],
  guides: [],
  type: "credit_note",
  series: "FC01",
  customer: company,
  affected: { type: "factura", series: "F001", number: 1 },
  reasonCode: "06",
  reason: "Devolución total",
  ...changes,
});

/** Every kind of line, a discount, a payment in instalments, a detraction and a guide. */
export const fullFactura = (): Factura =>
  factura({
    number: 2,
    lines: [
      { ...drill, discount: "10.00", value: "90.00", igv: "16.20", unitPrice: "53.1", sunatCode: "27112700" },
      { ...drill, code: null, description: "Libro", igvTreatment: "exempt", unitPrice: "50", igv: "0.00" },
      { ...drill, code: null, description: "Fruta", igvTreatment: "unaffected", unitPrice: "50", igv: "0.00" },
      {
        ...drill,
        description: "Broca de regalo",
        quantity: "1",
        igvTreatment: "free",
        unitValue: "5",
        unitPrice: "5",
        value: "5.00",
        igv: "0.00",
      },
    ],
    totals: { taxed: "90.00", exempt: "100.00", unaffected: "100.00", free: "5.00", igv: "16.20", total: "306.20" },
    payment: {
      kind: "credit",
      instalments: [
        { amount: "100.00", dueDate: "2027-01-30" },
        { amount: "175.58", dueDate: "2027-02-28" },
      ],
    },
    detraction: { goodsCode: "019", percentage: "10", amount: "30.62", bankAccount: "00-000-000000" },
    guides: ["T001-12"],
  });

export const voidFacturas = (): VoidRequestInput => ({
  type: "factura",
  issuer,
  documentsDate: "2026-12-29",
  noticeDate: "2026-12-30",
  sequence: 1,
  documents: [
    { series: "F001", number: 1, reason: "Error en el cliente" },
    { series: "F001", number: 2, reason: "Venta duplicada" },
  ],
});

export const voidBoletas = (): VoidRequestInput => ({
  type: "boleta",
  issuer,
  documentsDate: "2026-12-29",
  noticeDate: "2026-12-30",
  sequence: 1,
  currency: "PEN",
  documents: [
    { series: "B001", number: 1, customer: null, igvPercentage: "18.00", totals: common.totals },
    {
      series: "B001",
      number: 2,
      customer: person,
      igvPercentage: "18.00",
      totals: { taxed: "0.00", exempt: "20.00", unaffected: "5.00", free: "1.00", igv: "0.00", total: "25.00" },
    },
  ],
});

/** The company, as the recipient of a transfer between its branches. */
export const itself = { idType: "ruc", idNumber: RUC, name: issuer.legalName, address: null } as const;

export const publicTransport = {
  kind: "public",
  handoverDate: "2026-12-31",
  carrier: { ruc: "20000000003", name: "TRANSPORTES DE PRUEBA S.A.", mtcNumber: "151234CNG" },
} as const;

export const guideLine: GuideRequestInput["lines"][number] = {
  code: "TAL-1",
  sunatCode: "27112700",
  description: "Taladro",
  unit: "NIU",
  quantity: "2.0000",
};

/** Two drills to a customer, in our own truck. */
export const guide = (changes: Partial<GuideRequestInput> = {}): GuideRequestInput => ({
  issuer,
  series: "T001",
  number: 1,
  issueDate: "2026-12-30",
  issueTime: "10:15:00",
  recipient: company,
  reason: { kind: "sale" },
  transport: {
    kind: "private",
    startDate: "2026-12-30",
    plate: "ABC123",
    driver: {
      idType: "dni",
      idNumber: "00000001",
      firstNames: "PERSONA",
      lastNames: "DE PRUEBA",
      licence: "Q00000001",
    },
  },
  grossWeight: { value: "12.500", unit: "KGM" },
  packages: 2,
  origin: { ubigeo: "150101", address: "AV. DE PRUEBA 123", establishmentCode: null },
  destination: { ubigeo: "150122", address: "CALLE DEL CLIENTE 456", establishmentCode: null },
  lines: [guideLine],
  relatedDocuments: [{ type: "factura", series: "F001", number: 1 }],
  note: "Entregar en la puerta 2",
  ...changes,
});

export const transferGuide = (changes: Partial<GuideRequestInput> = {}): GuideRequestInput =>
  guide({
    recipient: itself,
    reason: { kind: "branch_transfer" },
    origin: { ubigeo: "150101", address: "AV. DE PRUEBA 123", establishmentCode: "0000" },
    destination: { ubigeo: "150122", address: "AV. DE LA SUCURSAL 789", establishmentCode: "0001" },
    relatedDocuments: [],
    note: null,
    ...changes,
  });
