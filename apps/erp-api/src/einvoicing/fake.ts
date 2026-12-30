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
  /** Rejected because of the company's certificate: the next ones would be too. */
  "bad_certificate",
  /** Wrong data: SUNAT did not register it. */
  "invalid",
  /** SUNAT is down. */
  "unavailable",
  "account_blocked",
  /** It has no answer at first; asking later, or sending the same file again, gives it. */
  "processing",
  /** No answer, but SUNAT did receive and accept it. */
  "timeout_after_accepting",
  /** No answer, and it never arrived. */
  "timeout_before_arriving",
  /** SUNAT has another document under the number. */
  "conflict",
  /** The document is accepted, but it cannot be voided. */
  "refused",
] as const;
export type FakeScenario = (typeof FAKE_SCENARIOS)[number];

/** Where the fake remembers what "SUNAT" has. A Worker needs one that outlives the request. */
export interface FakeStore {
  /**
   * Replaces a value with what `change` answers, or leaves it if that is undefined. Returns the value before.
   * Nothing else may touch the key meanwhile: two sends at once must not both find it empty.
   */
  update(key: string, change: (before: string | undefined) => string | undefined): Promise<string | undefined>;
}

export function memoryStore(): FakeStore {
  const values = new Map<string, string>();
  return {
    update: async (key, change) => {
      const before = values.get(key);
      const after = change(before);
      if (after !== undefined) values.set(key, after);
      return before;
    },
  };
}

type Stored = {
  state: "accepted" | "rejected" | "voided" | "processing";
  hash: string;
  /** Its void will be refused. */
  keep?: boolean;
};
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
  private readonly lookups: StatusOutcome[] = [];

  constructor(private readonly store: FakeStore = memoryStore()) {}

  /** Answers of the next sends, in order. They win over the ones written in the document. */
  next(...scenarios: FakeScenario[]): void {
    this.queue.push(...scenarios);
  }

  /** Answers of the next lookups with `getStatus`, in order, e.g. while SUNAT is still down. */
  nextStatus(...outcomes: StatusOutcome[]): void {
    this.lookups.push(...outcomes);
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
    const saved: Record<string, Stored> = {
      rejected: { state: "rejected", hash },
      bad_certificate: { state: "rejected", hash },
      processing: { state: "processing", hash },
      conflict: { state: "accepted", hash: "another document" },
      refused: { state: "accepted", hash, keep: true },
    };
    const known = await this.update<Stored>(fileName, (before) => {
      if (before) return before.state === "processing" ? { ...before, state: "accepted" } : undefined;
      return scenario === "invalid" ? undefined : (saved[scenario] ?? { state: "accepted", hash });
    });
    if (known) {
      const invalid = known.state === "rejected" || known.state === "voided";
      return { kind: "already_registered", invalid, issues: [REGISTERED] };
    }
    switch (scenario) {
      case "invalid":
        return { kind: "not_reported", retryable: false, issues: [INVALID] };
      case "rejected":
        return { kind: "rejected", issues: [REJECTED], receipt: receiptOf(fileName) };
      case "bad_certificate": {
        const receipt = receiptOf(fileName);
        return { kind: "rejected", issues: [BAD_CERTIFICATE], receipt, accountProblem: true };
      }
      case "processing":
        return { kind: "processing" };
      case "timeout_after_accepting":
        return { kind: "unknown", issues: [TIMEOUT] };
      case "conflict":
        return { kind: "already_registered", invalid: false, issues: [REGISTERED] };
      default:
        return accepted(fileName, hash, scenario === "observed" ? [OBSERVED] : []);
    }
  }

  canLookUp({ series }: Pick<DocumentRef, "series">): boolean {
    return series.startsWith("F");
  }

  async getStatus(ref: DocumentRef): Promise<StatusOutcome> {
    const told = this.lookups.shift();
    if (told) return told;
    if (!this.canLookUp(ref)) return { kind: "unknown", issues: [NO_LOOKUP] };
    const fileName = fileNameOf(ref);
    const known = await this.update<Stored>(fileName, (before) =>
      before?.state === "processing" ? { ...before, state: "accepted" } : undefined,
    );
    if (!known) return { kind: "not_found" };
    switch (known.state) {
      case "voided":
        return { kind: "voided" };
      case "rejected":
        return { kind: "rejected", issues: [REJECTED], receipt: receiptOf(fileName) };
      default:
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
    // Another system may have used the same number for its own notice.
    if (scenario === "conflict" || (await this.read(ticket))) return NOTICE_TAKEN;
    const documents = documentsOf(payload);
    let refused = scenario === "refused";
    for (const fileName of documents) {
      const known = await this.read<Stored>(fileName);
      if (known?.state === "voided") return { kind: "already_registered", what: "document", issues: [REGISTERED] };
      // A boleta that was numbered but never sent can be voided too.
      const voidable = known ? known.state === "accepted" : isBoleta(fileName);
      if (!voidable) {
        return { kind: "not_reported", retryable: false, issues: [NOT_REGISTERED], receipt: receiptOf(ticket) };
      }
      refused ||= known?.keep ?? false;
    }
    if (scenario === "bad_certificate") {
      const receipt = receiptOf(ticket);
      return { kind: "not_reported", retryable: false, issues: [BAD_CERTIFICATE], receipt, accountProblem: true };
    }
    if (scenario === "invalid" || scenario === "rejected") {
      return { kind: "not_reported", retryable: false, issues: [INVALID], receipt: null };
    }
    const taken = await this.update<Notice>(ticket, (before) => (before ? undefined : { documents, refused }));
    if (taken) return NOTICE_TAKEN;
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
      await this.update<Stored>(fileName, (before) => ({ hash: "", ...before, state: "voided" }));
    }
    return { kind: "voided", receipt: receiptOf(ticket) };
  }

  private scenarioOf(payload: Payload): FakeScenario {
    return this.queue.shift() ?? writtenScenario(payload);
  }

  private read<T>(key: string): Promise<T | undefined> {
    return this.update<T>(key, () => undefined);
  }

  private update<T>(key: string, change: (before: T | undefined) => T | undefined): Promise<T | undefined> {
    return updateJson(this.store, key, change);
  }
}

/** The scenario written in a text of the document. */
export const writtenScenario = ({ xml }: Payload): FakeScenario =>
  (TAG.exec(xml)?.[1] as FakeScenario | undefined) ?? "accepted";

/** `FakeStore.update`, for values that are not text. */
export async function updateJson<T>(
  store: FakeStore,
  key: string,
  change: (before: T | undefined) => T | undefined,
): Promise<T | undefined> {
  const parse = (value: string | undefined) => (value === undefined ? undefined : (JSON.parse(value) as T));
  const before = await store.update(key, (value) => {
    const after = change(parse(value));
    return after === undefined ? undefined : JSON.stringify(after);
  });
  return parse(before);
}

export const UNAVAILABLE: Issue = { code: "0109", message: "El sistema no puede responder su solicitud (simulado)" };
export const WRONG_LOGIN: Issue = { code: "0102", message: "Usuario o contraseña incorrectos (simulado)" };
export const TIMEOUT: Issue = { code: "TIMEOUT", message: "SUNAT no respondió a tiempo (simulado)" };
export const REGISTERED: Issue = { code: "1033", message: "El comprobante fue registrado previamente (simulado)" };
export const INVALID: Issue = { code: "1001", message: "El dato ingresado no cumple con el estándar (simulado)" };
export const REJECTED: Issue = { code: "2017", message: "El dato ingresado del receptor no es válido (simulado)" };
export const BAD_CERTIFICATE: Issue = { code: "2325", message: "El certificado no es válido (simulado)" };
export const OBSERVED: Issue = { code: "4000", message: "El comprobante tiene observaciones (simulado)" };
const NOT_REGISTERED: Issue = { code: "2105", message: "Comprobante a dar de baja no registrado (simulado)" };
const TOO_LATE: Issue = { code: "2957", message: "Excede el plazo para darlo de baja (simulado)" };
export const UNKNOWN_TICKET: Issue = { code: "0127", message: "El ticket no existe (simulado)" };
const NO_LOOKUP: Issue = { code: "0010", message: "Solo se pueden consultar series que empiezan con F (simulado)" };

const NOTICE_TAKEN: VoidOutcome = { kind: "already_registered", what: "notice", issues: [REGISTERED] };

const isBoleta = (fileName: string) => fileName.split("-")[1] === TYPE_CODES.boleta;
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

export async function payloadOf({ fileName, xml }: Unsigned): Promise<Payload> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(xml)));
  return { fileName, xml: `<?xml version="1.0" encoding="UTF-8"?>${xml}`, hash: btoa(String.fromCharCode(...digest)) };
}

/** `xml`: only for what the ERP reads from it. */
export function receiptOf(fileName: string, xml?: string): Receipt {
  const content = strToU8(`Constancia simulada de ${fileName}. No tiene valor tributario.`);
  const files = { [`R-${fileName}.txt`]: content, ...(xml && { [`R-${fileName}.xml`]: strToU8(xml) }) };
  return { fileName: `R-${fileName}.zip`, zip: zipSync(files) };
}

export function accepted(
  fileName: string,
  hash: string,
  observations: Issue[] = [],
  receipt = receiptOf(fileName),
): SendOutcome {
  const registered: Registered = { total: null, customerId: null, issueDate: null, hash };
  return { kind: "accepted", registered, observations, receipt };
}
