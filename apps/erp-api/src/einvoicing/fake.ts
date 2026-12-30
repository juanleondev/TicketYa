import { strToU8, zipSync } from "fflate";
import {
  type DocumentRef,
  type EInvoicingProvider,
  type Issue,
  type Payload,
  parseRequest,
  type Receipt,
  type Registered,
  type SendOutcome,
  type StatusOutcome,
  type VoidOutcome,
} from "./provider";
import { type IssueRequestInput, issueRequestSchema, type VoidRequestInput, voidRequestSchema } from "./request";
import { buildDocument, buildVoid, TYPE_CODES, type Unsigned } from "./sunat/ubl";

/** What the fake can be told to answer. Without instructions it accepts everything. */
export const FAKE_SCENARIOS = [
  "accepted",
  /** Accepted with observations. */
  "observed",
  "rejected",
  /** Wrong data: SUNAT did not register it. */
  "invalid",
  /** SUNAT is down. */
  "unavailable",
  "account_blocked",
  /** It has no answer at first; asking later gives it. */
  "processing",
  /** No answer, but SUNAT did receive and accept it. */
  "timeout_after_accepting",
  /** No answer, and it never arrived. */
  "timeout_before_arriving",
  /** SUNAT has another document under the number. */
  "conflict",
  /** Only for voids: the document cannot be voided any more. */
  "refused",
] as const;
export type FakeScenario = (typeof FAKE_SCENARIOS)[number];

/** Where the fake remembers what "SUNAT" has. A Worker needs one that outlives the request. */
export interface FakeStore {
  get(key: string): Promise<string | undefined>;
  put(key: string, value: string): Promise<void>;
}

function memoryStore(): FakeStore {
  const values = new Map<string, string>();
  return {
    get: async (key) => values.get(key),
    put: async (key, value) => void values.set(key, value),
  };
}

type Stored = { state: "accepted" | "rejected" | "voided" | "processing"; hash: string };
/** A void waiting for its ticket. */
type Notice = { documents: string[]; refused: boolean };

const TAG = new RegExp(`\\[sunat:(${FAKE_SCENARIOS.join("|")})\\]`);

/**
 * SUNAT for development, tests and previews: it calls nobody and no document has tax value. It
 * builds the same XML as the real adapter, and remembers what it was sent. To get another answer,
 * write its scenario in any text of the document, e.g. a line called "Taladro [sunat:rejected]",
 * or call `next` in a test.
 */
export class FakeProvider implements EInvoicingProvider {
  readonly boletaChannel = "individual";
  private readonly queue: FakeScenario[] = [];

  constructor(private readonly store: FakeStore = memoryStore()) {}

  /** Answers of the next sends, in order. They win over the ones written in the document. */
  next(...scenarios: FakeScenario[]): void {
    this.queue.push(...scenarios);
  }

  async prepare(request: IssueRequestInput): Promise<Payload> {
    return payloadOf(buildDocument(parseRequest(issueRequestSchema, request)));
  }

  async prepareVoid(request: VoidRequestInput): Promise<Payload> {
    return payloadOf(buildVoid(parseRequest(voidRequestSchema, request)));
  }

  async issue(payload: Payload): Promise<SendOutcome> {
    const scenario = this.scenarioOf(payload);
    // What fails before SUNAT looks at the document.
    if (scenario === "unavailable") return { kind: "not_reported", retryable: true, issues: [UNAVAILABLE] };
    if (scenario === "account_blocked") return { kind: "account_blocked", issues: [WRONG_LOGIN] };
    if (scenario === "timeout_before_arriving") return { kind: "unknown", issues: [TIMEOUT] };

    const { fileName, hash } = payload;
    const known = await this.read<Stored>(fileName);
    if (known?.state === "processing") return { kind: "processing" };
    if (known) return { kind: "already_registered", invalid: known.state !== "accepted", issues: [REGISTERED] };

    const save = (state: Stored["state"], savedHash = hash) => this.write<Stored>(fileName, { state, hash: savedHash });
    switch (scenario) {
      case "invalid":
        return { kind: "not_reported", retryable: false, issues: [INVALID] };
      case "rejected":
      case "refused":
        await save("rejected");
        return { kind: "rejected", issues: [REJECTED], receipt: receiptOf(fileName) };
      case "processing":
        await save("processing");
        return { kind: "processing" };
      case "timeout_after_accepting":
        await save("accepted");
        return { kind: "unknown", issues: [TIMEOUT] };
      case "conflict":
        await save("accepted", "another document");
        return { kind: "already_registered", invalid: false, issues: [REGISTERED] };
      default:
        await save("accepted");
        return accepted(fileName, hash, scenario === "observed" ? [OBSERVED] : []);
    }
  }

  async getStatus(ref: DocumentRef): Promise<StatusOutcome> {
    if (!ref.series.startsWith("F")) return { kind: "unknown", issues: [NO_LOOKUP] };
    const fileName = fileNameOf(ref);
    const known = await this.read<Stored>(fileName);
    if (!known) return { kind: "not_found" };
    switch (known.state) {
      case "voided":
        return { kind: "voided" };
      case "rejected":
        return { kind: "rejected", issues: [REJECTED], receipt: receiptOf(fileName) };
      default:
        await this.write<Stored>(fileName, { ...known, state: "accepted" });
        return accepted(fileName, known.hash);
    }
  }

  async void(payload: Payload): Promise<VoidOutcome> {
    const scenario = this.scenarioOf(payload);
    if (scenario === "unavailable")
      return { kind: "not_reported", retryable: true, issues: [UNAVAILABLE], receipt: null };
    if (scenario === "account_blocked") return { kind: "account_blocked", issues: [WRONG_LOGIN] };
    if (scenario === "timeout_before_arriving") return { kind: "unknown", issues: [TIMEOUT] };

    const ticket = payload.fileName;
    if (await this.read(ticket)) return { kind: "already_registered", what: "notice", issues: [REGISTERED] };
    const documents = documentsOf(payload);
    for (const fileName of documents) {
      const state = (await this.read<Stored>(fileName))?.state;
      if (state === "voided") return { kind: "already_registered", what: "document", issues: [REGISTERED] };
      if (state !== "accepted") {
        return { kind: "not_reported", retryable: false, issues: [NOT_REGISTERED], receipt: receiptOf(ticket) };
      }
    }
    if (scenario === "invalid" || scenario === "rejected") {
      return { kind: "not_reported", retryable: false, issues: [INVALID], receipt: null };
    }
    await this.write<Notice>(ticket, { documents, refused: scenario === "refused" });
    if (scenario === "timeout_after_accepting") {
      await this.finish(ticket);
      return { kind: "unknown", issues: [TIMEOUT] };
    }
    return { kind: "processing", ticket };
  }

  async getVoidStatus(ref: DocumentRef, ticket?: string): Promise<VoidOutcome> {
    if (ticket) return this.finish(ticket);
    if (!ref.series.startsWith("F")) return { kind: "unknown", issues: [NO_LOOKUP] };
    const known = await this.read<Stored>(fileNameOf(ref));
    return known?.state === "voided" ? { kind: "voided", receipt: null } : { kind: "not_found" };
  }

  private async finish(ticket: string): Promise<VoidOutcome> {
    const notice = await this.read<Notice>(ticket);
    if (!notice) return { kind: "unknown", issues: [UNKNOWN_TICKET] };
    if (notice.refused) return { kind: "refused", issues: [TOO_LATE], receipt: receiptOf(ticket) };
    for (const fileName of notice.documents) {
      const known = await this.read<Stored>(fileName);
      if (known) await this.write<Stored>(fileName, { ...known, state: "voided" });
    }
    return { kind: "voided", receipt: receiptOf(ticket) };
  }

  private scenarioOf({ xml }: Payload): FakeScenario {
    return this.queue.shift() ?? (TAG.exec(xml)?.[1] as FakeScenario | undefined) ?? "accepted";
  }

  private async read<T>(key: string): Promise<T | undefined> {
    const value = await this.store.get(key);
    return value === undefined ? undefined : (JSON.parse(value) as T);
  }

  private write<T>(key: string, value: T): Promise<void> {
    return this.store.put(key, JSON.stringify(value));
  }
}

const UNAVAILABLE: Issue = { code: "0109", message: "El sistema no puede responder su solicitud (simulado)" };
const WRONG_LOGIN: Issue = { code: "0102", message: "Usuario o contraseña incorrectos (simulado)" };
const TIMEOUT: Issue = { code: "TIMEOUT", message: "SUNAT no respondió a tiempo (simulado)" };
const REGISTERED: Issue = { code: "1033", message: "El comprobante fue registrado previamente (simulado)" };
const INVALID: Issue = { code: "1001", message: "El dato ingresado no cumple con el estándar (simulado)" };
const REJECTED: Issue = { code: "2017", message: "El dato ingresado del receptor no es válido (simulado)" };
const OBSERVED: Issue = { code: "4000", message: "El comprobante tiene observaciones (simulado)" };
const NOT_REGISTERED: Issue = { code: "2105", message: "Comprobante a dar de baja no registrado (simulado)" };
const TOO_LATE: Issue = { code: "2957", message: "Excede el plazo para darlo de baja (simulado)" };
const UNKNOWN_TICKET: Issue = { code: "0127", message: "El ticket no existe (simulado)" };
const NO_LOOKUP: Issue = { code: "0010", message: "Solo se pueden consultar series que empiezan con F (simulado)" };

const fileNameOf = (ref: DocumentRef) => `${ref.issuerRuc}-${TYPE_CODES[ref.type]}-${ref.series}-${ref.number}`;

/** File names of the documents that a notice voids. */
function documentsOf({ fileName, xml }: Payload): string[] {
  const ruc = fileName.slice(0, 11);
  const facturas = xml.matchAll(/<sac:DocumentSerialID>(.+?)<\/.+?<sac:DocumentNumberID>(\d+)</g);
  const boletas = xml.matchAll(
    /<cbc:LineID>\d+<\/cbc:LineID><cbc:DocumentTypeCode>03<\/cbc:DocumentTypeCode><cbc:ID>(.+?)</g,
  );
  return [
    ...[...facturas].map(([, series, number]) => `${ruc}-01-${series}-${number}`),
    ...[...boletas].map(([, id]) => `${ruc}-03-${id}`),
  ];
}

async function payloadOf({ fileName, xml }: Unsigned): Promise<Payload> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(xml)));
  return { fileName, xml: `<?xml version="1.0" encoding="UTF-8"?>${xml}`, hash: btoa(String.fromCharCode(...digest)) };
}

function receiptOf(fileName: string): Receipt {
  const content = strToU8(`Constancia simulada de ${fileName}. No tiene valor tributario.`);
  return { fileName: `R-${fileName}.zip`, zip: zipSync({ [`R-${fileName}.txt`]: content }) };
}

function accepted(fileName: string, hash: string, observations: Issue[] = []): SendOutcome {
  const registered: Registered = { total: null, customerId: null, issueDate: null, hash };
  return { kind: "accepted", registered, observations, receipt: receiptOf(fileName) };
}
