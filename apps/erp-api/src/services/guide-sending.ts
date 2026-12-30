import { schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import type { GuideProvider } from "../einvoicing/guide";
import {
  afterGuide,
  firstGuideStep,
  type GuideOutcome,
  guideMayBeThere,
  guideTicketOf,
  lastGuideDay,
  needsNewGuideFile,
} from "../einvoicing/guiding";
import { systemBranches } from "../lib/branch-access";
import { readDespatchGuide, type SavedGuide, toGuideRequest } from "./despatch-guides";
import type { BaseFacts, Context, Kind, Sendable } from "./sendable";
import { currentGuideAccountId } from "./sunat-guide-account";

export const DESPATCH_GUIDE: Kind = {
  table: schema.despatchGuide,
  entity: "despatch_guide",
  owner: "guideId",
  pausedBy: "guideId",
};

type On = Context<GuideProvider, BaseFacts & { saved: SavedGuide }>;

/**
 * Sender's guides. Their rules are in `einvoicing/guiding.ts`. `credentialsId`: the ones with which `connect` opens
 * SUNAT's service of guides. Accepting or refusing one moves no stock: a person says what became of the goods.
 */
export function despatchGuides(
  connect: Sendable<GuideProvider, On["facts"], GuideOutcome>["connect"],
  credentialsId: string | null,
): Sendable<GuideProvider, On["facts"], GuideOutcome> {
  return {
    ...DESPATCH_GUIDE,
    connect,
    async load(tx, tenantId, id) {
      const saved = await readDespatchGuide(tx, tenantId, systemBranches(), id);
      return { issuerRuc: saved.guide.issuerRuc, pausedBy: { guideId: id }, saved };
    },
    firstStep: ({ progress }) => firstGuideStep(progress),
    needsNewFile: ({ progress }, signedWithCurrentAccount) => needsNewGuideFile(progress, signedWithCurrentAccount),
    prepare: ({ provider, facts }) => provider.prepare(toGuideRequest(facts.saved)),
    async send({ provider, facts, progress }, payload) {
      const lastDay = lastGuideDay(facts.saved.guide.issueDate);
      // One that may have arrived goes again whatever the day: SUNAT says what it did with the first.
      if (toLimaDateString(progress.now) > lastDay && !guideMayBeThere(progress.past)) {
        const message = "Ya pasó el plazo para enviar esta guía a SUNAT";
        return { kind: "not_reported", retryable: false, issues: [{ code: "LATE", message }] };
      }
      const outcome = await provider.send(payload);
      return outcome.kind === "received" ? { kind: "processing", ticket: outcome.ticket } : outcome;
    },
    lookUp({ provider, progress }, payload) {
      const ticket = guideTicketOf(progress.past);
      if (!ticket || !payload) throw new Error("There is no ticket to ask for");
      return provider.getTicket(ticket, payload);
    },
    decide: (step, outcome, { progress }) => afterGuide(step, outcome, progress),
    loginChanged: async (tx, tenantId) => (await currentGuideAccountId(tx, tenantId)) !== credentialsId,
  };
}
