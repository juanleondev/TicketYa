import { describe, expect, it } from "vitest";
import { FAKE_SCENARIOS, FakeProvider, type FakeScenario } from "../../src/einvoicing/fake";
import { type DocumentRef, InvalidRequestError } from "../../src/einvoicing/provider";
import { boleta, drill, factura, RUC, voidBoletas, voidFacturas } from "./samples";

const ref: DocumentRef = { issuerRuc: RUC, type: "factura", series: "F001", number: 1 };
const boletaRef: DocumentRef = { ...ref, type: "boleta", series: "B001" };

/** What the first send answers, and what a lookup says afterwards. */
async function send(scenario: FakeScenario) {
  const sunat = new FakeProvider();
  sunat.next(scenario);
  const payload = await sunat.prepare(factura());
  const outcome = await sunat.issue(payload);
  return { sunat, payload, outcome, status: await sunat.getStatus(ref) };
}

describe("fake documents", () => {
  it.each<[FakeScenario, object, string]>([
    ["accepted", { kind: "accepted", observations: [] }, "accepted"],
    ["observed", { kind: "accepted", observations: [{ code: "4000" }] }, "accepted"],
    ["rejected", { kind: "rejected" }, "rejected"],
    ["bad_certificate", { kind: "rejected", accountProblem: true }, "rejected"],
    ["invalid", { kind: "not_reported", retryable: false }, "not_found"],
    ["unavailable", { kind: "not_reported", retryable: true }, "not_found"],
    ["account_blocked", { kind: "account_blocked" }, "not_found"],
    ["processing", { kind: "processing" }, "accepted"],
    ["timeout_after_accepting", { kind: "unknown" }, "accepted"],
    ["timeout_before_arriving", { kind: "unknown" }, "not_found"],
    ["conflict", { kind: "already_registered", invalid: false }, "accepted"],
    ["refused", { kind: "accepted" }, "accepted"],
  ])("answers %s", async (scenario, expected, laterStatus) => {
    const { outcome, status } = await send(scenario);
    expect(outcome).toMatchObject(expected);
    expect(status.kind).toBe(laterStatus);
  });

  it("proves with the hash whether what SUNAT has is ours", async () => {
    const ours = await send("timeout_after_accepting");
    expect(ours.status).toMatchObject({ registered: { hash: ours.payload.hash } });
    const other = await send("conflict");
    expect(other.status).not.toMatchObject({ registered: { hash: other.payload.hash } });
  });

  it("never registers a number twice", async () => {
    const { sunat, payload } = await send("accepted");
    expect(await sunat.issue(payload)).toMatchObject({ kind: "already_registered", invalid: false });
    const rejected = await send("rejected");
    expect(await rejected.sunat.issue(rejected.payload)).toMatchObject({ kind: "already_registered", invalid: true });
  });

  it("takes only one of two documents sent at once with the same number", async () => {
    const sunat = new FakeProvider();
    const payloads = [
      await sunat.prepare(factura()),
      await sunat.prepare(factura({ lines: [{ ...drill, description: "Otro" }] })),
    ];
    const outcomes = await Promise.all(payloads.map((payload) => sunat.issue(payload)));
    expect(outcomes.map(({ kind }) => kind).sort()).toEqual(["accepted", "already_registered"]);
  });

  it("answers the same file sent again for a boleta that was in process", async () => {
    const sunat = new FakeProvider();
    sunat.next("processing");
    const payload = await sunat.prepare(boleta());
    expect((await sunat.issue(payload)).kind).toBe("processing");
    expect(await sunat.issue(payload)).toMatchObject({ kind: "already_registered", invalid: false });
  });

  it("answers lookups with what it was told", async () => {
    const { sunat } = await send("timeout_after_accepting");
    sunat.nextStatus({ kind: "unknown", issues: [] }, { kind: "processing" });
    expect((await sunat.getStatus(ref)).kind).toBe("unknown");
    expect((await sunat.getStatus(ref)).kind).toBe("processing");
    expect((await sunat.getStatus(ref)).kind).toBe("accepted");
  });

  it("takes the same file once SUNAT is back", async () => {
    const { sunat, payload } = await send("unavailable");
    expect((await sunat.issue(payload)).kind).toBe("accepted");
  });

  it("does what a text of the document says", async () => {
    const sunat = new FakeProvider();
    for (const [index, scenario] of FAKE_SCENARIOS.entries()) {
      const lines = [{ ...drill, description: `Taladro [sunat:${scenario}]` }];
      const written = await sunat.issue(await sunat.prepare(factura({ number: index + 1, lines })));
      const { outcome } = await send(scenario);
      expect(written.kind).toBe(outcome.kind);
    }
  });

  it("cannot look up boletas, like SUNAT", async () => {
    const sunat = new FakeProvider();
    await sunat.issue(await sunat.prepare(boleta()));
    expect((await sunat.getStatus(boletaRef)).kind).toBe("unknown");
  });

  it("refuses wrong data before sending", async () => {
    await expect(new FakeProvider().prepare(factura({ customer: null }))).rejects.toBeInstanceOf(InvalidRequestError);
  });
});

describe("fake voids", () => {
  async function withDocuments() {
    const sunat = new FakeProvider();
    for (const number of [1, 2]) {
      await sunat.issue(await sunat.prepare(factura({ number })));
      await sunat.issue(await sunat.prepare(boleta({ number })));
    }
    return sunat;
  }

  it("voids every document of the notice when its ticket is asked for", async () => {
    const sunat = await withDocuments();
    const outcome = await sunat.void(await sunat.prepareVoid(voidFacturas()));
    if (outcome.kind !== "processing") throw new Error(outcome.kind);
    expect((await sunat.getStatus(ref)).kind).toBe("accepted");
    expect((await sunat.getVoidStatus(ref)).kind).toBe("not_found");
    expect((await sunat.getVoidStatus(ref, outcome.ticket)).kind).toBe("voided");
    expect((await sunat.getStatus({ ...ref, number: 2 })).kind).toBe("voided");
    expect((await sunat.void(await sunat.prepareVoid({ ...voidFacturas(), sequence: 2 }))).kind).toBe(
      "already_registered",
    );
  });

  it("voids boletas", async () => {
    const sunat = await withDocuments();
    const outcome = await sunat.void(await sunat.prepareVoid(voidBoletas()));
    if (outcome.kind !== "processing") throw new Error(outcome.kind);
    expect((await sunat.getVoidStatus(boletaRef, outcome.ticket)).kind).toBe("voided");
    expect((await sunat.getVoidStatus(boletaRef)).kind).toBe("unknown");
  });

  it.each<[FakeScenario, string, string]>([
    ["unavailable", "not_reported", "not_found"],
    ["account_blocked", "account_blocked", "not_found"],
    ["invalid", "not_reported", "not_found"],
    ["bad_certificate", "not_reported", "not_found"],
    ["timeout_before_arriving", "unknown", "not_found"],
    ["timeout_after_accepting", "unknown", "voided"],
    ["conflict", "already_registered", "not_found"],
  ])("answers %s", async (scenario, first, later) => {
    const sunat = await withDocuments();
    sunat.next(scenario);
    expect((await sunat.void(await sunat.prepareVoid(voidFacturas()))).kind).toBe(first);
    expect((await sunat.getVoidStatus(ref)).kind).toBe(later);
  });

  it("voids a boleta that was never sent, and its number is used up", async () => {
    const sunat = new FakeProvider();
    const outcome = await sunat.void(await sunat.prepareVoid(voidBoletas()));
    if (outcome.kind !== "processing") throw new Error(outcome.kind);
    expect((await sunat.getVoidStatus(boletaRef, outcome.ticket)).kind).toBe("voided");
    expect(await sunat.issue(await sunat.prepare(boleta()))).toMatchObject({
      kind: "already_registered",
      invalid: true,
    });
  });

  it("refuses to void a boleta whose text says so", async () => {
    const sunat = new FakeProvider();
    const lines = [{ ...drill, description: "Taladro [sunat:refused]" }];
    expect((await sunat.issue(await sunat.prepare(boleta({ lines })))).kind).toBe("accepted");
    const outcome = await sunat.void(await sunat.prepareVoid(voidBoletas()));
    if (outcome.kind !== "processing") throw new Error(outcome.kind);
    expect((await sunat.getVoidStatus(boletaRef, outcome.ticket)).kind).toBe("refused");
  });

  it("refuses to void what is too late or was never accepted", async () => {
    const sunat = await withDocuments();
    sunat.next("refused");
    const outcome = await sunat.void(await sunat.prepareVoid(voidFacturas()));
    if (outcome.kind !== "processing") throw new Error(outcome.kind);
    expect((await sunat.getVoidStatus(ref, outcome.ticket)).kind).toBe("refused");
    expect((await sunat.getStatus(ref)).kind).toBe("accepted");

    const empty = new FakeProvider();
    expect(await empty.void(await empty.prepareVoid(voidFacturas()))).toMatchObject({
      kind: "not_reported",
      retryable: false,
    });
  });
});
