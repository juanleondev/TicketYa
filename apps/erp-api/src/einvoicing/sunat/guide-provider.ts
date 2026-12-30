import {
  type GuideProvider,
  type GuideRequestInput,
  type GuideSendOutcome,
  type GuideTicketOutcome,
  guideRequestSchema,
} from "../guide";
import { InvalidRequestError, type Payload, parseRequest } from "../provider";
import { readCdr, unreadReceipt, zipPayload } from "./cdr";
import { type GuideCredentials, type GuideEndpoints, GuideRest, type RestAnswer } from "./guide-rest";
import { buildGuide } from "./guide-ubl";
import {
  cdrOutcome,
  guideErrors,
  guideLookupFailure,
  guideSendFailure,
  isAccepted,
  isUnknownTicket,
  UNREADABLE,
} from "./outcomes";
import type { SunatAccount } from "./provider";
import { sign } from "./sign";
import { type Transport, toBase64 } from "./soap";

export type GuideAccount = SunatAccount & { guides: GuideCredentials };

/** Sends the guides of one company straight to SUNAT. Get it from `createGuideProvider`. */
export class SunatGuideProvider implements GuideProvider {
  private readonly rest: GuideRest;

  constructor(
    private readonly account: GuideAccount,
    endpoints: GuideEndpoints,
    transport: Partial<Transport> = {},
  ) {
    this.rest = new GuideRest(endpoints, account.login, account.guides, transport);
  }

  async prepare(input: GuideRequestInput): Promise<Payload> {
    const request = parseRequest(guideRequestSchema, input);
    this.checkIssuer(request.issuer.ruc);
    return sign(buildGuide(request), this.account.certificate);
  }

  async send(payload: Payload): Promise<GuideSendOutcome> {
    const { fileName } = payload;
    this.checkIssuer(fileName.slice(0, 11));
    const zip = zipPayload(payload);
    const archivo = { nomArchivo: `${fileName}.zip`, arcGreZip: toBase64(zip), hashZip: await sha256(zip) };
    const answer = await this.rest.call("POST", fileName, { archivo });
    if (answer.kind !== "result") return guideSendFailure(answer);
    const ticket = textIn(answer.body, "numTicket");
    return ticket ? { kind: "received", ticket } : { kind: "unknown", issues: [UNREADABLE] };
  }

  async getTicket(ticket: string, payload: Payload): Promise<GuideTicketOutcome> {
    this.checkIssuer(payload.fileName.slice(0, 11));
    const answer = await this.rest.call("GET", `envios/${encodeURIComponent(ticket)}`);
    return answer.kind === "result" ? readTicket(answer, payload) : guideLookupFailure(answer);
  }

  /** One company's guide must never go out with another one's certificate and login. */
  private checkIssuer(ruc: string): void {
    if (ruc === this.account.login.ruc) return;
    throw new InvalidRequestError([{ path: "issuer.ruc", message: "Is not the company of this account" }]);
  }
}

/** 0 it was processed, 98 it is waiting, 99 it has errors: with a CDR if SUNAT got to read the guide. */
function readTicket({ status, body }: Extract<RestAnswer, { kind: "result" }>, payload: Payload): GuideTicketOutcome {
  const code = Number(textIn(body, "codRespuesta") ?? -1);
  if (code === 98) return { kind: "processing" };
  const content = textIn(body, "arcCdr");
  const cdr = readCdr(content, payload.fileName);
  const errors = guideErrors(body, status);
  // Both have to say that it is accepted: the goods leave because of this answer.
  if (cdr && (code === 0 || !isAccepted(cdr.code))) return cdrOutcome(cdr, payload);
  if (code === 99 && !content && textIn(body, "indCdrGenerado") !== "1" && errors.length) {
    if (errors.some(isUnknownTicket)) return { kind: "not_found", issues: errors };
    const failure = guideSendFailure({ kind: "error", status, issues: errors });
    return failure.kind === "account_blocked" ? { ...failure, ended: true } : failure;
  }
  // Without its CDR we ask again: it is the proof, and it must be kept.
  const issues = [...errors, ...(cdr ? [cdr.issue] : []), UNREADABLE];
  return { kind: "unknown", issues, ...unreadReceipt(content, payload.fileName) };
}

function textIn(body: object, name: string): string | null {
  const value = (body as Record<string, unknown>)[name];
  return typeof value === "string" || typeof value === "number" ? String(value).trim() || null : null;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
