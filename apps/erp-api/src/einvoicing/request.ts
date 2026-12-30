/** What a document and a void need, in our own words: nothing here knows SUNAT's XML or its services. */
import { type Decimal, decimal, sum } from "@ticketya/erp-db/decimal";
import { z } from "zod";

/** SUNAT accepts products and rates that differ from their rounded result by up to this much. */
const ROUNDING_TOLERANCE = "1";
/** Above it, a boleta must say who the customer is (rule R8 of docs/erp/einvoicing.md). */
const ANONYMOUS_LIMIT = "700";

/** A number written wrong stops there: the checks between amounts would fail on it. */
const numeric = (format: RegExp) => z.string().regex(format, { abort: true });
const amountSchema = numeric(/^\d{1,12}\.\d{2}$/);
export const unitAmountSchema = numeric(/^\d{1,12}(\.\d{1,10})?$/);
const percentageSchema = numeric(/^\d{1,2}(\.\d{1,2})?$/);
export const rucSchema = z.string().regex(/^\d{11}$/);
export const ubigeoSchema = z.string().regex(/^\d{6}$/);
export const numberSchema = z.number().int().min(1).max(99_999_999);
const seriesSchema = z.string().regex(/^[FB][0-9A-Z]{3}$/);

/** Characters that XML cannot carry are removed, and any run of spaces becomes one. */
const clean = (value: string) =>
  value
    .replace(/\p{Surrogate}/gu, "\uFFFD")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: XML 1.0 does not allow them.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
export const textSchema = (max: number, min = 1) => z.string().transform(clean).pipe(z.string().min(min).max(max));
/** For addresses and reasons, which other screens accept longer than SUNAT: the rest is cut off. */
export const cutTextSchema = (max: number) =>
  z
    .string()
    .transform((value) => clean(clean(value).slice(0, max)))
    .pipe(z.string().min(1));

export const issuerSchema = z.object({
  ruc: rucSchema,
  legalName: textSchema(1500),
  tradeName: textSchema(1500).nullable(),
  address: cutTextSchema(200).nullable(),
  ubigeo: ubigeoSchema.nullable(),
  /** Code of the branch in the company's RUC. `0000` is the fiscal address. */
  establishmentCode: z.string().regex(/^\d{4}$/),
});

const ID_FORMATS = {
  ruc: /^\d{11}$/,
  dni: /^\d{8}$/,
  ce: /^[A-Z0-9]{4,12}$/,
  passport: /^[A-Z0-9]{4,12}$/,
} as const;

export const customerSchema = z
  .object({
    idType: z.enum(["ruc", "dni", "ce", "passport"]),
    idNumber: z.string(),
    /** SUNAT refuses shorter names. */
    name: textSchema(1500, 3),
    address: cutTextSchema(200).nullable(),
  })
  .refine((customer) => ID_FORMATS[customer.idType].test(customer.idNumber), { path: ["idNumber"] });

const lineSchema = z
  .object({
    code: textSchema(30).nullable(),
    /** SUNAT's product code. Send it only when it is valid: from 2027 a wrong one is rejected (R9). */
    sunatCode: z
      .string()
      .regex(/^\d{8}$/)
      .nullable(),
    description: textSchema(500),
    /** SUNAT's unit code, e.g. `NIU`. */
    unit: z.string().regex(/^[A-Z0-9]{1,3}$/),
    quantity: unitAmountSchema,
    /** `free`: given away for nothing. Its amounts are only a reference and are not charged. */
    igvTreatment: z.enum(["taxed", "exempt", "unaffected", "free"]),
    /** Without IGV and before the discount. */
    unitValue: unitAmountSchema,
    /** With IGV and after the discount. */
    unitPrice: unitAmountSchema,
    /** Without IGV, for the whole line. `0.00` when there is none. */
    discount: amountSchema,
    /** `quantity` × `unitValue` − `discount`. */
    value: amountSchema,
    igv: amountSchema,
  })
  .superRefine((line, ctx) => {
    const wrong = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (decimal(line.quantity).eq("0")) wrong("quantity", "Must be positive");
    // Below the tolerance, a forgotten IGV would go unnoticed here, but not at SUNAT.
    if (line.igvTreatment === "taxed" && decimal(line.igv).eq("0")) wrong("igv", "Taxed lines have IGV");
    if (line.igvTreatment !== "taxed" && !decimal(line.igv).eq("0")) wrong("igv", "Only taxed lines have IGV");
    if (line.igvTreatment === "free" && !decimal(line.discount).eq("0")) wrong("discount", "Free lines have none");
    if (!near(decimal(line.quantity).times(decimal(line.unitValue)).minus(decimal(line.discount)), line.value)) {
      wrong("value", "Does not match quantity, unit value and discount");
    }
    if (!near(decimal(line.quantity).times(decimal(line.unitPrice)), sum([line.value, line.igv]))) {
      wrong("unitPrice", "Does not match quantity, value and IGV");
    }
  });

const near = (a: Decimal, b: Decimal | string) => a.minus(decimal(b)).abs().lte(ROUNDING_TOLERANCE);

const totalsSchema = z.object({
  taxed: amountSchema,
  exempt: amountSchema,
  unaffected: amountSchema,
  free: amountSchema,
  igv: amountSchema,
  /** What the customer pays. */
  total: amountSchema,
});

const addsUp = (totals: z.output<typeof totalsSchema>) =>
  sum([totals.taxed, totals.exempt, totals.unaffected, totals.igv]).eq(totals.total);

const affectedSchema = z.object({
  type: z.enum(["factura", "boleta"]),
  series: seriesSchema,
  number: numberSchema,
});

const commonFields = {
  issuer: issuerSchema,
  series: seriesSchema,
  number: numberSchema,
  /** In Lima. */
  issueDate: z.iso.date(),
  issueTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/),
  /** Null: a final consumer who did not identify themselves. */
  customer: customerSchema.nullable(),
  currency: z.enum(["PEN", "USD"]),
  /** Of the issue date: `18` is 18%. */
  igvPercentage: percentageSchema,
  lines: z.array(lineSchema).min(1).max(1000),
  totals: totalsSchema,
  /** Accepted despatch guides of these goods, e.g. `T001-12`. */
  guides: z.array(z.string().regex(/^[A-Z0-9]{4}-\d{1,8}$/)).max(100),
};

const facturaSchema = z.object({
  type: z.literal("factura"),
  ...commonFields,
  payment: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("cash") }),
    z.object({
      kind: z.literal("credit"),
      /** What is still owed to the company: the total, less what was paid at once and the detraction. */
      instalments: z
        .array(z.object({ amount: amountSchema, dueDate: z.iso.date() }))
        .min(1)
        .max(999),
    }),
  ]),
  detraction: z
    .object({
      /** Code of the goods or service, SUNAT's catalog 54. */
      goodsCode: z.string().regex(/^\d{3}$/),
      percentage: percentageSchema,
      /** Always in soles. */
      amount: amountSchema,
      /** The company's account at the Banco de la Nación. */
      bankAccount: z.string().regex(/^[\d-]{3,100}$/),
    })
    .nullable(),
});

const boletaSchema = z.object({ type: z.literal("boleta"), ...commonFields });

const creditNoteSchema = z.object({
  type: z.literal("credit_note"),
  ...commonFields,
  affected: affectedSchema,
  /** SUNAT's catalog 09. Exports (11), IVAP (12) and new payment dates (13) need more fields. */
  reasonCode: z.enum(["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"]),
  reason: cutTextSchema(500),
});

/** A document to issue. Amounts are checked against each other, never computed or rounded here. */
export const issueRequestSchema = z
  .discriminatedUnion("type", [facturaSchema, boletaSchema, creditNoteSchema])
  .superRefine((request, ctx) => {
    const wrong = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
    const { totals, lines, customer } = request;

    const valueIn = (treatment: IssueLine["igvTreatment"]) =>
      sum(lines.filter((line) => line.igvTreatment === treatment).map((line) => line.value));
    for (const treatment of ["taxed", "exempt", "unaffected", "free"] as const) {
      if (!valueIn(treatment).eq(totals[treatment])) wrong(["totals", treatment], "Is not the sum of its lines");
    }
    if (!sum(lines.map((line) => line.igv)).eq(totals.igv)) wrong(["totals", "igv"], "Is not the sum of the lines");
    if (!addsUp(totals)) wrong(["totals", "total"], "Is not the sum of the other totals");
    const igvOf = (value: string) => decimal(value).times(decimal(request.igvPercentage)).div("100");
    if (!near(igvOf(totals.taxed), totals.igv)) wrong(["totals", "igv"], "Does not match the percentage");
    for (const [index, line] of lines.entries()) {
      if (line.igvTreatment === "taxed" && !near(igvOf(line.value), line.igv)) {
        wrong(["lines", index, "igv"], "Does not match the percentage");
      }
    }

    const original = request.type === "credit_note" ? request.affected : request;
    const letter = original.type === "factura" ? "F" : "B";
    if (original !== request && !original.series.startsWith(letter))
      wrong(["affected", "series"], `Must start with ${letter}`);
    if (!request.series.startsWith(letter)) wrong(["series"], `Must start with ${letter}`);

    // Discounts and gifts after the sale (R16).
    if (
      request.type === "credit_note" &&
      original.type === "boleta" &&
      ["04", "05", "08"].includes(request.reasonCode)
    ) {
      wrong(["reasonCode"], "Not allowed for a boleta");
    }

    if (original.type === "factura" && customer?.idType !== "ruc") wrong(["customer"], "Needs a RUC");
    if (request.type === "boleta" && !customer) {
      if (request.currency !== "PEN") wrong(["customer"], "Required in dollars");
      if (decimal(totals.total).gt(ANONYMOUS_LIMIT)) wrong(["customer"], `Required above S/ ${ANONYMOUS_LIMIT}`);
    }

    if (request.type === "factura" && request.payment.kind === "credit") {
      const { instalments } = request.payment;
      // The detraction is in soles: in dollars it cannot be compared here.
      const detraction = request.currency === "PEN" ? (request.detraction?.amount ?? "0") : "0";
      if (sum([...instalments.map((instalment) => instalment.amount), detraction]).gt(totals.total)) {
        wrong(["payment", "instalments"], "Add up to more than the total less the detraction");
      }
      for (const [index, { amount, dueDate }] of instalments.entries()) {
        if (decimal(amount).eq("0")) wrong(["payment", "instalments", index, "amount"], "Must be positive");
        if (dueDate <= request.issueDate)
          wrong(["payment", "instalments", index, "dueDate"], "Must be after the issue");
      }
    }
  });

const noticeFields = {
  issuer: issuerSchema,
  /** Issue date of the documents to void: a notice only holds documents of one day (R12). */
  documentsDate: z.iso.date(),
  /** Day of the notice, in Lima. */
  noticeDate: z.iso.date(),
  /** Number of the notice among those of its kind and day. Never used twice. */
  sequence: z.number().int().min(1).max(99_999),
};

/** SUNAT accepts or refuses a notice as a whole, so a wrong document also stops the others in it. */
export const voidRequestSchema = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("factura"),
      ...noticeFields,
      documents: z
        .array(z.object({ series: seriesSchema, number: numberSchema, reason: cutTextSchema(100) }))
        .min(1)
        .max(500),
    }),
    z.object({
      type: z.literal("boleta"),
      ...noticeFields,
      currency: z.enum(["PEN", "USD"]),
      /** Exactly what the boletas said. */
      documents: z
        .array(
          z.object({
            series: seriesSchema,
            number: numberSchema,
            customer: customerSchema.nullable(),
            /** As in the boleta, also when it has no IGV: SUNAT refuses the notice without it. */
            igvPercentage: percentageSchema,
            totals: totalsSchema.refine(addsUp, { path: ["total"], error: "Is not the sum of the other totals" }),
          }),
        )
        .min(1)
        .max(500),
    }),
  ])
  .superRefine((request, ctx) => {
    const letter = request.type === "factura" ? "F" : "B";
    const seen = new Set<string>();
    for (const [index, { series, number }] of request.documents.entries()) {
      const id = `${series}-${number}`;
      const path = ["documents", index, "series"];
      if (!series.startsWith(letter)) ctx.addIssue({ code: "custom", path, message: `Must start with ${letter}` });
      if (seen.has(id)) ctx.addIssue({ code: "custom", path, message: "Repeated document" });
      seen.add(id);
    }
    if (request.noticeDate < request.documentsDate) {
      ctx.addIssue({ code: "custom", path: ["noticeDate"], message: "Is before the documents" });
    }
  });

export type IssueRequestInput = z.input<typeof issueRequestSchema>;
export type IssueRequest = z.output<typeof issueRequestSchema>;
export type IssueLine = z.output<typeof lineSchema>;
export type Issuer = z.output<typeof issuerSchema>;
export type Customer = z.output<typeof customerSchema>;
export type VoidRequestInput = z.input<typeof voidRequestSchema>;
export type VoidRequest = z.output<typeof voidRequestSchema>;
