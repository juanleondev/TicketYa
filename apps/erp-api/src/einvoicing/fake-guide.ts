import {
  accepted,
  BAD_CERTIFICATE,
  type FakeScenario,
  type FakeStore,
  INVALID,
  memoryStore,
  OBSERVED,
  payloadOf,
  REGISTERED,
  REJECTED,
  receiptOf,
  TIMEOUT,
  UNAVAILABLE,
  UNKNOWN_TICKET,
  updateJson,
  WRONG_LOGIN,
  writtenScenario,
} from "./fake";
import {
  type GuideProvider,
  type GuideRequestInput,
  type GuideSendOutcome,
  type GuideTicketOutcome,
  guideRequestSchema,
} from "./guide";
import { type Payload, parseRequest } from "./provider";
import { buildGuide } from "./sunat/guide-ubl";

/** What "SUNAT" has under a number. */
type Stored = { state: "accepted" | "rejected"; hash: string };
/** What the ticket will say. `waits`: how many times it still says that it is in process. */
type Ticket = { scenario: FakeScenario | "registered"; invalid: boolean; hash: string; waits: number };

/**
 * SUNAT's service of guides for development, tests and previews. It calls nobody. As with `FakeProvider`,
 * the answer can be written in any text of the guide, e.g. "Taladro [sunat:rejected]", or told with `next`.
 */
export class FakeGuideProvider implements GuideProvider {
  private readonly queue: FakeScenario[] = [];

  constructor(private readonly store: FakeStore = memoryStore()) {}

  /** Answers of the next sends, in order. They win over the ones written in the guide. */
  next(...scenarios: FakeScenario[]): void {
    this.queue.push(...scenarios);
  }

  async prepare(request: GuideRequestInput): Promise<Payload> {
    return payloadOf(buildGuide(parseRequest(guideRequestSchema, request)));
  }

  async send(payload: Payload): Promise<GuideSendOutcome> {
    const scenario = this.queue.shift() ?? writtenScenario(payload);
    if (scenario === "unavailable") return { kind: "not_reported", retryable: true, issues: [UNAVAILABLE] };
    if (scenario === "account_blocked") return { kind: "account_blocked", issues: [WRONG_LOGIN] };
    if (scenario === "timeout_before_arriving") return { kind: "unknown", issues: [TIMEOUT] };

    const { fileName, hash } = payload;
    const known = await updateJson<Stored>(this.store, fileName, (before) => {
      if (before || scenario === "invalid") return undefined;
      if (scenario === "conflict") return { state: "accepted", hash: "another guide" };
      return { state: scenario === "rejected" || scenario === "bad_certificate" ? "rejected" : "accepted", hash };
    });
    // Only the first time: sent again, SUNAT already has it.
    if (scenario === "timeout_after_accepting" && !known) return { kind: "unknown", issues: [TIMEOUT] };

    const ticket = crypto.randomUUID();
    await updateJson<Ticket>(this.store, `ticket-${ticket}`, () => ({
      scenario: known || scenario === "conflict" ? "registered" : scenario,
      invalid: known?.state === "rejected",
      hash,
      waits: scenario === "processing" ? 1 : 0,
    }));
    return { kind: "received", ticket };
  }

  async getTicket(ticket: string, { fileName }: Payload): Promise<GuideTicketOutcome> {
    const found = await updateJson<Ticket>(this.store, `ticket-${ticket}`, (before) =>
      before?.waits ? { ...before, waits: before.waits - 1 } : undefined,
    );
    if (!found) return { kind: "not_found", issues: [UNKNOWN_TICKET] };
    if (found.waits > 0) return { kind: "processing" };
    switch (found.scenario) {
      case "registered":
        return { kind: "already_registered", invalid: found.invalid, issues: [REGISTERED] };
      case "invalid":
        return { kind: "not_reported", retryable: false, issues: [INVALID] };
      case "rejected":
        return { kind: "rejected", issues: [REJECTED], receipt: receiptOf(fileName) };
      case "bad_certificate":
        return { kind: "rejected", issues: [BAD_CERTIFICATE], receipt: receiptOf(fileName), accountProblem: true };
      default:
        return accepted(
          fileName,
          found.hash,
          found.scenario === "observed" ? [OBSERVED] : [],
          receiptOf(fileName, withQr(fileName)),
        );
    }
  }
}

/** An address like the ones of SUNAT, which opens nothing there. */
const withQr = (fileName: string) =>
  `<ApplicationResponse><DocumentDescription>https://e-factura.sunat.gob.pe/v1/contribuyente/gre/comprobantes/descargaqr?hashqr=SIMULADO-${fileName}</DocumentDescription></ApplicationResponse>`;
