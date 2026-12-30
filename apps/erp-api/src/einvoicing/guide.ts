/**
 * The sender's despatch guide ("guía de remisión remitente"): what it needs, in our own words, and what
 * the ERP asks of whoever takes it to SUNAT. Apart from `provider.ts` because SUNAT receives guides in
 * another service, with other credentials, and answers later, with a ticket.
 */
import { decimal } from "@ticketya/erp-db/decimal";
import { z } from "zod";
import type { Issue, Payload, SendOutcome } from "./provider";
import {
  customerSchema,
  cutTextSchema,
  issuerSchema,
  numberSchema,
  rucSchema,
  textSchema,
  ubigeoSchema,
  unitAmountSchema,
} from "./request";

/** Shorter than in a factura. */
const NAME_MAX = 250;

const positive = (value: string) => !decimal(value).eq("0");

const placeSchema = z.object({
  ubigeo: ubigeoSchema,
  address: cutTextSchema(500),
  /** Code of the branch in the company's RUC, when the place is one of its branches. */
  establishmentCode: z
    .string()
    .regex(/^\d{4}$/)
    .nullable(),
});

/** Without the hyphen: `ABC123`. */
const plateSchema = z.string().regex(/^(?!0+$)[A-Z0-9]{6,8}$/);

const driverSchema = z
  .object({
    idType: z.enum(["dni", "ce", "passport"]),
    idNumber: z.string(),
    firstNames: textSchema(NAME_MAX),
    lastNames: textSchema(NAME_MAX),
    licence: z.string().regex(/^(?!0+$)[A-Z0-9]{9,10}$/),
  })
  .refine(({ idType, idNumber }) => (idType === "dni" ? /^\d{8}$/ : /^[A-Z0-9]{4,12}$/).test(idNumber), {
    path: ["idNumber"],
  });

const transportSchema = z.discriminatedUnion("kind", [
  /** In vehicles of the company. */
  z.object({ kind: z.literal("private"), startDate: z.iso.date(), plate: plateSchema, driver: driverSchema }),
  /** In a car or a motorcycle (categories M1 and L): SUNAT does not ask for the vehicle or the driver. */
  z.object({ kind: z.literal("private_light"), startDate: z.iso.date() }),
  /** Another company takes the goods, and issues its own guide. */
  z.object({
    kind: z.literal("public"),
    /** Day the carrier gets the goods. */
    handoverDate: z.iso.date(),
    carrier: z.object({
      ruc: rucSchema,
      name: textSchema(NAME_MAX),
      /** Its registration at the Ministry of Transport. */
      mtcNumber: z
        .string()
        .regex(/^[A-Z0-9]{1,20}$/)
        .nullable(),
    }),
  }),
]);

const lineSchema = z.object({
  code: textSchema(30).nullable(),
  sunatCode: z
    .string()
    .regex(/^\d{8}$/)
    .nullable(),
  description: textSchema(500),
  /** SUNAT's unit code, e.g. `NIU`. */
  unit: z.string().regex(/^[A-Z0-9]{1,3}$/),
  quantity: unitAmountSchema.refine(positive, "Must be positive"),
});

export const guideRequestSchema = z
  .object({
    issuer: issuerSchema.extend({ legalName: cutTextSchema(NAME_MAX) }),
    series: z.string().regex(/^T[0-9A-Z]{3}$/),
    number: numberSchema,
    /** In Lima. */
    issueDate: z.iso.date(),
    issueTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/),
    /** In a transfer between branches, the company itself. */
    recipient: customerSchema.safeExtend({ name: textSchema(NAME_MAX, 3) }),
    reason: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("sale") }),
      z.object({ kind: z.literal("branch_transfer") }),
      z.object({ kind: z.literal("other"), description: textSchema(100, 3) }),
    ]),
    transport: transportSchema,
    /** With the packaging. */
    grossWeight: z.object({
      value: z
        .string()
        .regex(/^\d{1,12}(\.\d{1,3})?$/, { abort: true })
        .refine(positive, "Must be positive"),
      unit: z.enum(["KGM", "TNE"]),
    }),
    packages: z.number().int().min(1).max(999_999),
    origin: placeSchema,
    destination: placeSchema,
    lines: z.array(lineSchema).min(1).max(1000),
    /** Our facturas or boletas of these goods, if they were issued before. */
    relatedDocuments: z
      .array(
        z.object({
          type: z.enum(["factura", "boleta"]),
          series: z.string().regex(/^[FB][0-9A-Z]{3}$/),
          number: numberSchema,
        }),
      )
      .max(100),
    note: cutTextSchema(250).nullable(),
  })
  .superRefine((request, ctx) => {
    const wrong = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
    const { issuer, recipient, reason, transport, origin, destination, issueDate } = request;

    const toItself = recipient.idType === "ruc" && recipient.idNumber === issuer.ruc;
    if (reason.kind === "sale" && toItself) wrong(["recipient"], "Cannot be the company itself");
    if (reason.kind === "branch_transfer") {
      if (!toItself) wrong(["recipient"], "Must be the company itself");
      if (!origin.establishmentCode) wrong(["origin", "establishmentCode"], "Needed between branches");
      if (!destination.establishmentCode) wrong(["destination", "establishmentCode"], "Needed between branches");
      // Within one address no guide is needed (R18).
      if (origin.establishmentCode && origin.establishmentCode === destination.establishmentCode) {
        wrong(["destination", "establishmentCode"], "Is the same branch");
      }
    }

    const seen = new Set<string>();
    for (const [index, { type, series, number }] of request.relatedDocuments.entries()) {
      const id = `${series}-${number}`;
      const path = ["relatedDocuments", index, "series"];
      const letter = type === "factura" ? "F" : "B";
      if (!series.startsWith(letter)) wrong(path, `Must start with ${letter}`);
      if (seen.has(id)) wrong(path, "Repeated document");
      seen.add(id);
    }

    const [field, date] =
      transport.kind === "public"
        ? ["handoverDate", transport.handoverDate]
        : (["startDate", transport.startDate] as const);
    if (date < issueDate) wrong(["transport", field], "Is before the issue");
    if (transport.kind === "public" && transport.carrier.ruc === issuer.ruc) {
      wrong(["transport", "carrier", "ruc"], "Cannot be the company itself");
    }
  });

export type GuideRequestInput = z.input<typeof guideRequestSchema>;
export type GuideRequest = z.output<typeof guideRequestSchema>;

/** SUNAT gives a ticket, and then nothing else is known. The rest of the outcomes mean that there is none. */
export type GuideSendOutcome =
  | { kind: "received"; ticket: string }
  | Exclude<SendOutcome, { kind: "accepted" | "processing" }>;

/**
 * What became of a ticket. `not_found`: SUNAT does not know it. `ended`: the login was good, and it is the ticket what
 * finished with a problem of the account, which it will repeat forever.
 */
export type GuideTicketOutcome =
  | Exclude<SendOutcome, { kind: "account_blocked" }>
  | { kind: "account_blocked"; issues: Issue[]; ended?: true }
  | { kind: "not_found"; issues: Issue[] };

/** There is no way to ask for a guide by its number: without a ticket, the same file is sent again. */
export interface GuideProvider {
  /** Builds and signs, without calling anyone. Throws `InvalidRequestError`. */
  prepare(request: GuideRequestInput): Promise<Payload>;
  send(payload: Payload): Promise<GuideSendOutcome>;
  getTicket(ticket: string, payload: Payload): Promise<GuideTicketOutcome>;
}
