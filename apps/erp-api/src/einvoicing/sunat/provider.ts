import {
  type DocumentRef,
  type EInvoicingProvider,
  InvalidRequestError,
  type Payload,
  parseRequest,
  type SendOutcome,
  type StatusOutcome,
  type VoidOutcome,
} from "../provider";
import { type IssueRequestInput, issueRequestSchema, type VoidRequestInput, voidRequestSchema } from "../request";
import { isZip, readCdr, unreadReceipt, zipPayload } from "./cdr";
import type { SigningCertificate } from "./certificate";
import {
  cdrOutcome,
  lookupFailure,
  sendFailure,
  ticketFailure,
  UNREADABLE,
  voidCdrOutcome,
  voidFailure,
} from "./outcomes";
import { textOf } from "./read-xml";
import { sign } from "./sign";
import { type Answer, callSunat, type SoapTransport, type SolLogin, toBase64 } from "./soap";
import { buildDocument, buildVoid, TYPE_CODES } from "./ubl";

export type SunatAccount = { login: SolLogin; certificate: SigningCertificate };

/** `consult` looks documents up. SUNAT's test service has none. */
export type SunatEndpoints = { bill: string; consult: string | null };

const TIMEOUT_MS = 30_000;
const BUSY_DELAYS_MS = [1_000, 3_000, 6_000];
const NO_LOOKUP = { code: "NO_LOOKUP", message: "SUNAT no permite consultar este comprobante" };

/** Sends the documents of one company straight to SUNAT. Get it from `createProvider`. */
export class SunatProvider implements EInvoicingProvider {
  readonly boletaChannel = "individual";
  private readonly transport: SoapTransport;

  constructor(
    private readonly account: SunatAccount,
    private readonly endpoints: SunatEndpoints,
    transport: Partial<SoapTransport> = {},
  ) {
    // Called on its own, as Workers ask.
    this.transport = {
      fetch: (input, init) => fetch(input, init),
      timeoutMs: TIMEOUT_MS,
      busyDelaysMs: BUSY_DELAYS_MS,
      ...transport,
    };
  }

  async prepare(input: IssueRequestInput): Promise<Payload> {
    const request = parseRequest(issueRequestSchema, input);
    this.checkIssuer(request.issuer.ruc);
    return sign(buildDocument(request), this.account.certificate);
  }

  async prepareVoid(input: VoidRequestInput): Promise<Payload> {
    const request = parseRequest(voidRequestSchema, input);
    this.checkIssuer(request.issuer.ruc);
    return sign(buildVoid(request), this.account.certificate);
  }

  async issue(payload: Payload): Promise<SendOutcome> {
    const answer = await this.send("sendBill", payload);
    if (answer.kind !== "result") return sendFailure(answer);
    const content = textOf(answer.xml, "applicationResponse");
    const cdr = readCdr(content, payload.fileName);
    if (cdr) return cdrOutcome(cdr, payload);
    return { kind: "unknown", issues: [UNREADABLE], ...unreadReceipt(content, payload.fileName) };
  }

  canLookUp({ series }: Pick<DocumentRef, "series">): boolean {
    return this.endpoints.consult !== null && series.startsWith("F");
  }

  async getStatus(ref: DocumentRef): Promise<StatusOutcome> {
    const answer = await this.consult("getStatus", ref);
    if (!answer) return { kind: "unknown", issues: [NO_LOOKUP] };
    if (answer.kind !== "result") return lookupFailure(answer);
    const { code, issue } = statusOf(answer.xml);
    if (code === 3) return { kind: "voided" };
    if (code === 11) return { kind: "not_found" };
    if (code !== 1 && code !== 2) return { kind: "unknown", issues: [issue] };

    // The state alone does not say whose document it is: the CDR may bring its hash.
    const second = await this.consult("getStatusCdr", ref);
    if (second?.kind !== "result") return second ? lookupFailure(second) : { kind: "unknown", issues: [NO_LOOKUP] };
    const kind = code === 1 ? "accepted" : "rejected";
    const content = textOf(second.xml, "content");
    if (content) {
      const cdr = readCdr(content, fileNameOf(ref));
      const outcome = cdr && cdrOutcome(cdr);
      if (outcome?.kind === kind) return outcome;
      const issues = [issue, cdr?.issue ?? UNREADABLE];
      return { kind: "unknown", issues, ...unreadReceipt(content, fileNameOf(ref)) };
    }
    // It has no CDR only if it answers with the same state. Any other code means that it could not give it.
    const again = statusOf(second.xml);
    if (again.code !== code) return { kind: "unknown", issues: [issue, again.issue] };
    if (kind === "rejected") return { kind, issues: [issue], receipt: null };
    const registered = { total: null, customerId: null, issueDate: null, hash: null };
    return { kind, registered, observations: [], receipt: null };
  }

  async void(payload: Payload): Promise<VoidOutcome> {
    const answer = await this.send("sendSummary", payload);
    if (answer.kind !== "result") return voidFailure(answer);
    const ticket = textOf(answer.xml, "ticket");
    return ticket ? { kind: "processing", ticket } : { kind: "unknown", issues: [UNREADABLE] };
  }

  async getVoidStatus(ref: DocumentRef, ticket?: string): Promise<VoidOutcome> {
    this.checkIssuer(ref.issuerRuc);
    if (ticket) return this.readTicket(ticket);
    const answer = await this.consult("getStatus", ref);
    if (!answer) return { kind: "unknown", issues: [NO_LOOKUP] };
    if (answer.kind !== "result") return lookupFailure(answer);
    const { code, issue } = statusOf(answer.xml);
    if (code === 3) return { kind: "voided", receipt: null };
    return code === 1 ? { kind: "not_found" } : { kind: "unknown", issues: [issue] };
  }

  /** What happened to a notice: 0 it was processed, 98 it is waiting, 99 it has errors. */
  private async readTicket(ticket: string): Promise<VoidOutcome> {
    const answer = await this.call(this.endpoints.bill, "getStatus", { ticket });
    if (answer.kind !== "result") return lookupFailure(answer);
    const { code, issue } = statusOf(answer.xml);
    if (code === 98) return { kind: "processing", ticket };
    // Without its CDR we ask again: it is the proof, and it must be kept.
    const content = textOf(answer.xml, "content");
    const cdr = readCdr(content);
    if (cdr) return voidCdrOutcome(cdr, code === 0);
    // An error may come as plain text in the place of the CDR: "El ticket no existe".
    const text = content && !isZip(content) ? content : null;
    const problem = { ...issue, message: issue.message || (text?.slice(0, 500) ?? "") };
    if ((!content || text) && code !== 0 && code !== 99) return ticketFailure(problem);
    const receipt = text ? {} : unreadReceipt(content, `ticket-${ticket}`);
    return { kind: "unknown", issues: [problem, UNREADABLE], ...receipt };
  }

  private send(method: "sendBill" | "sendSummary", payload: Payload): Promise<Answer> {
    this.checkIssuer(payload.fileName.slice(0, 11));
    const contentFile = toBase64(zipPayload(payload));
    return this.call(this.endpoints.bill, method, { fileName: `${payload.fileName}.zip`, contentFile });
  }

  /** Null when SUNAT has no way to look that document up. */
  private async consult(method: "getStatus" | "getStatusCdr", ref: DocumentRef): Promise<Answer | null> {
    this.checkIssuer(ref.issuerRuc);
    if (!this.endpoints.consult || !this.canLookUp(ref)) return null;
    return this.call(this.endpoints.consult, method, {
      rucComprobante: ref.issuerRuc,
      tipoComprobante: TYPE_CODES[ref.type],
      serieComprobante: ref.series,
      numeroComprobante: String(ref.number),
    });
  }

  private call(url: string, method: string, parameters: Record<string, string>): Promise<Answer> {
    return callSunat(url, method, parameters, this.account.login, this.transport);
  }

  /** One company's document must never go out with another one's certificate and login. */
  private checkIssuer(ruc: string): void {
    if (ruc === this.account.login.ruc) return;
    throw new InvalidRequestError([{ path: "issuer.ruc", message: "Is not the company of this account" }]);
  }
}

const fileNameOf = (ref: DocumentRef) => `${ref.issuerRuc}-${TYPE_CODES[ref.type]}-${ref.series}-${ref.number}`;

/** `code` is -1 when there is none. */
function statusOf(xml: string) {
  const code = textOf(xml, "statusCode") ?? "";
  const message = textOf(xml, "statusMessage") ?? "";
  return { code: /^\d{1,4}$/.test(code) ? Number(code) : -1, issue: { code: code || UNREADABLE.code, message } };
}
