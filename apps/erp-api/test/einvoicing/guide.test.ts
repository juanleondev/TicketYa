import { describe, expect, it } from "vitest";
import { FakeGuideProvider } from "../../src/einvoicing/fake-guide";
import { type GuideRequestInput, guideRequestSchema } from "../../src/einvoicing/guide";
import { InvalidRequestError, parseRequest } from "../../src/einvoicing/provider";
import { readCertificate } from "../../src/einvoicing/sunat/certificate";
import { buildGuide } from "../../src/einvoicing/sunat/guide-ubl";
import { sign } from "../../src/einvoicing/sunat/sign";
import { SIGNATURE_SLOT } from "../../src/einvoicing/sunat/ubl";
import { newPfx } from "./certificates";
import { guide, guideLine, issuer, itself, publicTransport, transferGuide } from "./samples";
import { hasValidSignature } from "./verify";

const build = (request: GuideRequestInput) => buildGuide(parseRequest(guideRequestSchema, request));
/** One element per line, to read the differences. */
const pretty = (xml: string) => `${xml.replaceAll("><", ">\n<")}\n`;

describe("XML of a guide", () => {
  // The files are the expected XML. After changing them, check them against the UBL 2.1 schemas.
  it.each([
    ["guide-sale", guide()],
    ["guide-carrier", guide({ transport: publicTransport })],
    ["guide-transfer", transferGuide()],
  ])("writes %s", async (name, request) => {
    const { xml, fileName } = build(request);
    expect(fileName).toBe("20000000001-09-T001-1");
    expect(xml.split(SIGNATURE_SLOT)).toHaveLength(2);
    await expect(pretty(xml)).toMatchFileSnapshot(`xml/${name}.xml`);
  });

  it("is signed as the other documents", async () => {
    const { xml } = await sign(build(guide()), readCertificate(newPfx("clave"), "clave"));
    expect(hasValidSignature(xml)).toBe(true);
    expect(hasValidSignature(xml.replace("Taladro", "Martillo"))).toBe(false);
  });

  it("keeps a long address whole", () => {
    const address = `AV. ${"LARGA ".repeat(45)}123`;
    expect(build(guide({ destination: { ...guide().destination, address } })).xml).toContain(address);
  });

  it("asks nothing about a car or a motorcycle", () => {
    const { xml } = build(guide({ transport: { kind: "private_light", startDate: "2026-12-30" } }));
    expect(xml).toContain("SUNAT_Envio_IndicadorTrasladoVehiculoM1L");
    expect(xml).not.toContain("cac:DriverPerson");
    expect(xml).not.toContain("cac:TransportEquipment");
  });

  it("writes the text of another reason", () => {
    const { xml } = build(guide({ reason: { kind: "other", description: "Préstamo a un cliente" } }));
    expect(xml).toContain("<cbc:HandlingCode>13</cbc:HandlingCode>");
    expect(xml).toContain("<cbc:HandlingInstructions>Préstamo a un cliente</cbc:HandlingInstructions>");
  });
});

describe("checks of a guide", () => {
  const related = { type: "factura", series: "F001", number: 1 } as const;
  const privately = guide().transport as Extract<GuideRequestInput["transport"], { kind: "private" }>;
  const carrier = (changes: { ruc: string }) => ({
    ...publicTransport,
    carrier: { ...publicTransport.carrier, ...changes },
  });

  it.each<[string, GuideRequestInput, string]>([
    ["a sale to the company itself", guide({ recipient: itself }), "recipient"],
    ["a transfer to someone else", transferGuide({ recipient: guide().recipient }), "recipient"],
    [
      "a transfer without the code of the branch",
      transferGuide({ origin: { ...transferGuide().origin, establishmentCode: null } }),
      "origin.establishmentCode",
    ],
    [
      "a transfer to the same branch",
      transferGuide({ destination: transferGuide().origin }),
      "destination.establishmentCode",
    ],
    ["another reason without its text", guide({ reason: { kind: "other", description: " " } }), "reason.description"],
    ["a late start", guide({ transport: { ...privately, startDate: "2026-12-29" } }), "transport.startDate"],
    [
      "a late handover",
      guide({ transport: { ...publicTransport, handoverDate: "2026-12-29" } }),
      "transport.handoverDate",
    ],
    ["the company as its carrier", guide({ transport: carrier({ ruc: issuer.ruc }) }), "transport.carrier.ruc"],
    ["a plate with a hyphen", guide({ transport: { ...privately, plate: "ABC-123" } }), "transport.plate"],
    ["a plate of zeros", guide({ transport: { ...privately, plate: "000000" } }), "transport.plate"],
    [
      "a short licence",
      guide({ transport: { ...privately, driver: { ...privately.driver, licence: "Q123" } } }),
      "transport.driver.licence",
    ],
    [
      "a wrong DNI",
      guide({ transport: { ...privately, driver: { ...privately.driver, idNumber: "123" } } }),
      "transport.driver.idNumber",
    ],
    ["no weight", guide({ grossWeight: { value: "0.000", unit: "KGM" } }), "grossWeight.value"],
    ["no packages", guide({ packages: 0 }), "packages"],
    ["no goods", guide({ lines: [] }), "lines"],
    ["a line without quantity", guide({ lines: [{ ...guideLine, quantity: "0" }] }), "lines.0.quantity"],
    ["the same factura twice", guide({ relatedDocuments: [related, related] }), "relatedDocuments.1.series"],
    [
      "a factura with the series of a boleta",
      guide({ relatedDocuments: [{ ...related, series: "B001" }] }),
      "relatedDocuments.0.series",
    ],
    [
      "a recipient with a name too long",
      guide({ recipient: { ...guide().recipient, name: "A".repeat(251) } }),
      "recipient.name",
    ],
    ["a series of a factura", guide({ series: "F001" }), "series"],
  ])("refuses %s", (_name, request, path) => {
    const wrong = guideRequestSchema.safeParse(request).error?.issues.map((issue) => issue.path.join("."));
    expect(wrong).toEqual([path]);
  });
});

describe("fake service of guides", () => {
  const send = async (provider: FakeGuideProvider, request = guide()) => {
    const payload = await provider.prepare(request);
    const sent = await provider.send(payload);
    if (sent.kind !== "received") return sent;
    return provider.getTicket(sent.ticket, payload);
  };

  it("accepts a guide, with its receipt", async () => {
    const answer = await send(new FakeGuideProvider());
    expect(answer).toMatchObject({ kind: "accepted", receipt: { fileName: "R-20000000001-09-T001-1.zip" } });
  });

  it.each([
    ["observed", { kind: "accepted", observations: [{ code: "4000" }] }],
    ["rejected", { kind: "rejected" }],
    ["bad_certificate", { kind: "rejected", accountProblem: true }],
    ["invalid", { kind: "not_reported", retryable: false }],
    ["unavailable", { kind: "not_reported", retryable: true }],
    ["account_blocked", { kind: "account_blocked" }],
    ["timeout_before_arriving", { kind: "unknown" }],
    ["timeout_after_accepting", { kind: "unknown" }],
    ["conflict", { kind: "already_registered", invalid: false }],
  ] as const)("can answer %s, written in the guide", async (scenario, expected) => {
    const request = guide({ note: `Prueba [sunat:${scenario}]` });
    expect(await send(new FakeGuideProvider(), request)).toMatchObject(expected);
  });

  it("keeps a ticket waiting", async () => {
    const provider = new FakeGuideProvider();
    provider.next("processing");
    const payload = await provider.prepare(guide());
    const sent = await provider.send(payload);
    const ticket = sent.kind === "received" ? sent.ticket : "";
    expect(await provider.getTicket(ticket, payload)).toEqual({ kind: "processing" });
    expect(await provider.getTicket(ticket, payload)).toMatchObject({ kind: "accepted" });
    expect(await provider.getTicket("another", payload)).toMatchObject({ kind: "not_found" });
  });

  it("remembers what it was sent", async () => {
    const provider = new FakeGuideProvider();
    provider.next("timeout_before_arriving", "timeout_after_accepting");
    expect(await send(provider)).toMatchObject({ kind: "unknown" });
    expect(await send(provider)).toMatchObject({ kind: "unknown" });
    expect(await send(provider)).toMatchObject({ kind: "already_registered", invalid: false });
    provider.next("rejected");
    expect(await send(provider, guide({ number: 2 }))).toMatchObject({ kind: "rejected" });
    expect(await send(provider, guide({ number: 2 }))).toMatchObject({ kind: "already_registered", invalid: true });
  });

  it("gives an answer when the guide that got none is sent again", async () => {
    const provider = new FakeGuideProvider();
    const request = guide({ note: "[sunat:timeout_after_accepting]" });
    expect(await send(provider, request)).toMatchObject({ kind: "unknown" });
    expect(await send(provider, request)).toMatchObject({ kind: "already_registered", invalid: false });
  });

  it("refuses wrong data before sending", async () => {
    await expect(new FakeGuideProvider().prepare(guide({ packages: 0 }))).rejects.toThrow(InvalidRequestError);
  });
});
