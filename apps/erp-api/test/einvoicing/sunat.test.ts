import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { createProvider } from "../../src/einvoicing/create";
import { FakeProvider } from "../../src/einvoicing/fake";
import type { DocumentRef } from "../../src/einvoicing/provider";
import { readCertificate } from "../../src/einvoicing/sunat/certificate";
import { SunatProvider } from "../../src/einvoicing/sunat/provider";
import { newPfx } from "./certificates";
import { boleta, factura, issuer, RUC, voidBoletas, voidFacturas } from "./samples";
import { cdr, fault, result } from "./sunat-answers";

const account = {
  login: { ruc: RUC, user: "USUARIO1", password: "clave-secreta" },
  certificate: readCertificate(newPfx("x"), "x"),
};
const ref: DocumentRef = { issuerRuc: RUC, type: "factura", series: "F001", number: 1 };
const boletaRef: DocumentRef = { ...ref, type: "boleta", series: "B001" };
const ticketName = `${RUC}-RA-20261230-1`;

type Reply = string | { status: number; body?: string } | Error;

/** An adapter whose SUNAT gives these answers, in order. */
function sunat(...replies: Reply[]) {
  const calls: { url: string; init: RequestInit; body: string }[] = [];
  const fetch = async (url: unknown, init: RequestInit = {}) => {
    calls.push({ url: String(url), init, body: String(init.body) });
    const reply = replies.shift();
    if (reply === undefined) throw new Error("Unexpected call");
    if (reply instanceof Error) throw reply;
    // Faults come with HTTP 500.
    if (typeof reply === "string") return new Response(reply, { status: reply.includes(":Fault>") ? 500 : 200 });
    return new Response(reply.body ?? "<html>Error</html>", { status: reply.status });
  };
  const endpoints = { bill: "https://bill.test/", consult: "https://consult.test/" };
  const transport = { fetch: fetch as typeof globalThis.fetch, busyDelaysMs: [1, 1] };
  return { calls, provider: new SunatProvider(account, endpoints, transport) };
}

const bill = (content: string) => result("sendBill", `<applicationResponse>${content}</applicationResponse>`);
const issue = async (reply: Reply) => {
  const { provider } = sunat(reply);
  return provider.issue(await provider.prepare(factura()));
};

describe("sendBill", () => {
  it("sends the signed file in a ZIP, with the login", async () => {
    const { provider, calls } = sunat(bill(cdr("0")));
    const payload = await provider.prepare(factura());
    await provider.issue(payload);
    const { url, init, body } = calls[0] ?? { url: "", init: {}, body: "" };
    expect(url).toBe("https://bill.test/");
    expect(init).toMatchObject({ method: "POST", redirect: "manual", headers: { soapaction: '"urn:sendBill"' } });
    expect(body).toContain(`<wsse:Username>${RUC}USUARIO1</wsse:Username>`);
    expect(body).toContain(`<fileName>${RUC}-01-F001-1.zip</fileName>`);
    const zip = Buffer.from(/<contentFile>(.+?)</.exec(body)?.[1] ?? "", "base64");
    const files = Object.entries(unzipSync(zip)).map(([name, bytes]) => [name, strFromU8(bytes)]);
    expect(files).toEqual([[`${RUC}-01-F001-1.xml`, payload.xml]]);
  });

  it("reads an accepted CDR", async () => {
    const { provider } = sunat(bill(cdr("0")));
    const payload = await provider.prepare(factura());
    const outcome = await provider.issue(payload);
    expect(outcome).toMatchObject({
      kind: "accepted",
      registered: { hash: payload.hash, customerId: "20000000002" },
      observations: [],
      receipt: { fileName: `R-${RUC}-01-F001-1.zip` },
    });
  });

  it.each(["UTF-8", "ISO-8859-1"] as const)("keeps the observations of a CDR in %s", async (encoding) => {
    const notes = ["4252 - El dato no está en el catálogo &amp; más", "Otra nota"];
    expect(await issue(bill(cdr("0", { notes, encoding })))).toMatchObject({
      kind: "accepted",
      observations: [
        { code: "4252", message: "El dato no está en el catálogo & más" },
        { code: "", message: "Otra nota" },
      ],
    });
  });

  it.each<[string, Reply, object]>([
    ["CDR 4000", bill(cdr("4000")), { kind: "accepted", observations: [{ code: "4000" }] }],
    [
      "CDR 2017",
      bill(cdr("2017")),
      { kind: "rejected", issues: [{ code: "2017", message: 'Descripción de "F001-1"' }] },
    ],
    ["CDR 2325: certificate", bill(cdr("2325")), { kind: "rejected", accountProblem: true }],
    ["CDR 2109: sent before", bill(cdr("2109")), { kind: "already_registered", invalid: false, receipt: {} }],
    ["CDR 2011: the company", bill(cdr("2011")), { kind: "rejected", accountProblem: true }],
    ["CDR with a code it does not know", bill(cdr("0999")), { kind: "unknown", receipt: {} }],
    ["2011: the company", fault("2011"), { kind: "account_blocked" }],
    ["0253: CDR lost", fault("0253"), { kind: "unknown" }],
    ["CDR 2987: voided", bill(cdr("2987")), { kind: "already_registered", invalid: true }],
    ["CDR 1001", bill(cdr("1001")), { kind: "not_reported", retryable: false }],
    ["CDR with a padded number", bill(cdr("0", { id: "F001-00000001" })), { kind: "accepted" }],
    [
      "CDR of another document",
      bill(cdr("0", { id: "F001-11" })),
      { kind: "unknown", receipt: { fileName: `R-${RUC}-01-F001-1.zip` } },
    ],
    ["CDR that is not a ZIP", bill("bm8gZXMgdW4gemlw"), { kind: "unknown" }],
    ["no CDR", bill(""), { kind: "unknown" }],
    ["0109: down", fault("0109"), { kind: "not_reported", retryable: true }],
    ["0102: login", fault("0102", "Usuario o contraseña"), { kind: "account_blocked", issues: [{ code: "0102" }] }],
    ["2325: certificate", fault("2325"), { kind: "account_blocked" }],
    ["0140: in process", fault("0140"), { kind: "processing" }],
    ["0151: name", fault("0151"), { kind: "not_reported", retryable: false }],
    ["0306: XML", fault("0306"), { kind: "not_reported", retryable: false }],
    ["0403: note of nothing", fault("0403"), { kind: "not_reported", retryable: false }],
    ["1033: sent before", fault("1033"), { kind: "already_registered", invalid: false }],
    ["0402: sent before", fault("402"), { kind: "already_registered", invalid: false }],
    ["1032: voided", fault("1032"), { kind: "already_registered", invalid: true }],
    ["2017", fault("2017"), { kind: "rejected", receipt: null }],
    ["code it does not know", fault("0999"), { kind: "unknown", issues: [{ code: "0999" }] }],
    ["fault without code", fault("x"), { kind: "unknown", issues: [{ code: "FAULT" }] }],
    ["HTTP 429", { status: 429 }, { kind: "not_reported", retryable: true }],
    ["HTTP 401 in a fault without code", { status: 401, body: fault("x") }, { kind: "account_blocked" }],
    ["HTTP 503", { status: 503 }, { kind: "unknown", issues: [{ code: "HTTP_503" }] }],
    ["a redirect", { status: 302 }, { kind: "unknown", issues: [{ code: "UNREADABLE" }] }],
    ["a page that is not SOAP", { status: 200 }, { kind: "unknown" }],
    ["a cut connection", new Error("reset"), { kind: "unknown", issues: [{ code: "NO_ANSWER" }] }],
  ])("understands %s", async (_, reply, expected) => {
    expect(await issue(reply)).toMatchObject(expected);
  });

  it("finds the code in the text of the fault too", async () => {
    const other = fault("")
      .replace("Mensaje de SUNAT", "1033")
      .replace("</faultstring>", "</faultstring><detail><message>Ya existe</message></detail>");
    expect(await issue(other)).toMatchObject({
      kind: "already_registered",
      issues: [{ code: "1033", message: "Ya existe" }],
    });
  });

  it("refuses documents of another company", async () => {
    const { provider, calls } = sunat();
    const other = { ...issuer, ruc: "20000000002" };
    await expect(provider.prepare(factura({ issuer: other }))).rejects.toThrow("issuer.ruc");
    const payload = { fileName: "20000000002-01-F001-1", xml: "", hash: "" };
    await expect(provider.issue(payload)).rejects.toThrow("issuer.ruc");
    await expect(provider.getStatus({ ...ref, issuerRuc: "20000000002" })).rejects.toThrow("issuer.ruc");
    await expect(provider.getVoidStatus({ ...ref, issuerRuc: "20000000002" }, "123")).rejects.toThrow("issuer.ruc");
    expect(calls).toHaveLength(0);
  });
});

describe("lookups", () => {
  const state = (code: string) =>
    result("getStatus", `<status><statusCode>${code}</statusCode><statusMessage>Estado</statusMessage></status>`);
  const withCdr = (content: string, code = "0004") =>
    result("getStatusCdr", `<statusCdr><content>${content}</content><statusCode>${code}</statusCode></statusCdr>`);

  it("asks by number", async () => {
    const { provider, calls } = sunat(state("0011"));
    expect(await provider.getStatus(ref)).toEqual({ kind: "not_found" });
    expect(calls[0]?.url).toBe("https://consult.test/");
    expect(calls[0]?.body).toContain(
      `<rucComprobante>${RUC}</rucComprobante><tipoComprobante>01</tipoComprobante><serieComprobante>F001</serieComprobante><numeroComprobante>1</numeroComprobante>`,
    );
  });

  it.each<[string, Reply[], object]>([
    [
      "accepted",
      [state("0001"), withCdr(cdr("0", { hash: "abc=" }))],
      { kind: "accepted", registered: { hash: "abc=" } },
    ],
    [
      "accepted, and SUNAT has no CDR",
      [state("0001"), withCdr("", "0001")],
      { kind: "accepted", registered: { hash: null }, receipt: null },
    ],
    ["accepted, but SUNAT could not give the CDR", [state("0001"), withCdr("", "0125")], { kind: "unknown" }],
    ["accepted, but its CDR did not come", [state("0001"), new Error("timeout")], { kind: "unknown" }],
    ["accepted, with the CDR of another", [state("0001"), withCdr(cdr("0", { id: "F001-9" }))], { kind: "unknown" }],
    ["accepted, and then a wrong login", [state("0001"), fault("0102")], { kind: "account_blocked" }],
    ["rejected", [state("0002"), withCdr(cdr("2017"))], { kind: "rejected", issues: [{ code: "2017" }] }],
    ["rejected, and SUNAT has no CDR", [state("0002"), withCdr("", "0002")], { kind: "rejected", receipt: null }],
    ["a state and a CDR that disagree", [state("0001"), withCdr(cdr("2017"))], { kind: "unknown" }],
    ["voided", [state("0003")], { kind: "voided" }],
    ["a RUC it does not know", [state("0008")], { kind: "unknown", issues: [{ code: "0008" }] }],
    // Nothing that goes wrong while asking says that the document is not there.
    ["service down", [fault("0109")], { kind: "unknown" }],
    ["wrong data", [fault("1001")], { kind: "unknown" }],
    ["wrong login", [fault("0102")], { kind: "account_blocked" }],
    ["timeout", [new Error("timeout")], { kind: "unknown" }],
  ])("understands %s", async (_, replies, expected) => {
    expect(await sunat(...replies).provider.getStatus(ref)).toMatchObject(expected);
  });

  it("does not ask for boletas", async () => {
    const { provider, calls } = sunat();
    expect((await provider.getStatus(boletaRef)).kind).toBe("unknown");
    expect((await provider.getVoidStatus(boletaRef)).kind).toBe("unknown");
    expect(calls).toHaveLength(0);
  });

  it("tells whether a document is voided when there is no ticket", async () => {
    expect(await sunat(state("0003")).provider.getVoidStatus(ref)).toEqual({ kind: "voided", receipt: null });
    expect(await sunat(state("0001")).provider.getVoidStatus(ref)).toEqual({ kind: "not_found" });
    expect((await sunat(state("0011")).provider.getVoidStatus(ref)).kind).toBe("unknown");
    expect((await sunat(fault("0109")).provider.getVoidStatus(ref)).kind).toBe("unknown");
  });
});

describe("voids", () => {
  it.each([
    ["facturas", voidFacturas(), "RA"],
    ["boletas", voidBoletas(), "RC"],
  ])("sends a notice of %s and gets its ticket", async (_, request, code) => {
    const { provider, calls } = sunat(result("sendSummary", "<ticket>123</ticket>"));
    expect(await provider.void(await provider.prepareVoid(request))).toEqual({ kind: "processing", ticket: "123" });
    expect(calls[0]?.body).toContain(`<fileName>${RUC}-${code}-20261230-1.zip</fileName>`);
  });

  it.each<[string, Reply, object]>([
    ["no ticket", result("sendSummary", ""), { kind: "unknown" }],
    ["0402: repeated notice", fault("0402"), { kind: "already_registered", what: "notice" }],
    ["2324: repeated notice", fault("2324"), { kind: "already_registered", what: "notice" }],
    ["2323: voided before", fault("2323"), { kind: "already_registered", what: "document" }],
    ["2957: too late", fault("2957"), { kind: "refused" }],
    ["2105: not registered", fault("2105"), { kind: "not_reported", retryable: false }],
    ["1032: voided before", fault("1032"), { kind: "already_registered", what: "document" }],
    ["0140: in process", fault("0140"), { kind: "processing" }],
    ["0130: down", fault("0130"), { kind: "not_reported", retryable: true }],
    ["0102: login", fault("0102"), { kind: "account_blocked" }],
    ["timeout", new Error("timeout"), { kind: "unknown" }],
  ])("understands %s", async (_, reply, expected) => {
    const { provider } = sunat(reply);
    expect(await provider.void(await provider.prepareVoid(voidFacturas()))).toMatchObject(expected);
  });

  const ticket = (code: string, content = "") =>
    result("getStatus", `<status><content>${content}</content><statusCode>${code}</statusCode></status>`);
  const noticeCdr = (code: string) => cdr(code, { id: "RA-20261230-1", name: ticketName });

  it.each<[string, Reply, object]>([
    ["done", ticket("0", noticeCdr("0")), { kind: "voided", receipt: { fileName: `R-${ticketName}.zip` } }],
    ["done, without its CDR", ticket("0"), { kind: "unknown" }],
    ["in process", ticket("98"), { kind: "processing", ticket: "123" }],
    ["in process, with zeros", ticket("0098"), { kind: "processing", ticket: "123" }],
    ["too late", ticket("99", noticeCdr("2957")), { kind: "refused", issues: [{ code: "2957" }] }],
    ["wrong data", ticket("99", noticeCdr("2105")), { kind: "not_reported", retryable: false }],
    ["voided before", ticket("99", noticeCdr("2323")), { kind: "already_registered", what: "document" }],
    ["voided boleta", ticket("99", noticeCdr("2987")), { kind: "already_registered", what: "document" }],
    ["certificate", ticket("99", noticeCdr("2325")), { kind: "not_reported", accountProblem: true }],
    ["an error as its state", ticket("0306"), { kind: "not_reported", retryable: false }],
    ["SUNAT is not working", ticket("0304", "No existe el archivo de schema"), { kind: "unknown" }],
    ["no permission", ticket("0154"), { kind: "account_blocked" }],
    [
      "errors, written as text",
      ticket("99", "Error en el proceso"),
      { kind: "unknown", issues: [{ code: "99", message: "Error en el proceso" }, { code: "UNREADABLE" }] },
    ],
    ["errors, but a CDR that accepts", ticket("99", noticeCdr("0")), { kind: "unknown", receipt: {} }],
    ["errors without a CDR", ticket("99"), { kind: "unknown" }],
    ["unknown ticket", fault("0127"), { kind: "unknown" }],
    ["service down", fault("0109"), { kind: "unknown" }],
  ])("understands a ticket: %s", async (_, reply, expected) => {
    const { provider, calls } = sunat(reply);
    expect(await provider.getVoidStatus(ref, "123")).toMatchObject(expected);
    expect(calls[0]?.url).toBe("https://bill.test/");
    expect(calls[0]?.body).toContain("<ticket>123</ticket>");
  });
});

describe("what SUNAT's test service really answered", () => {
  /** Copied on 2026-12-30, with invented data. */
  const real = (name: string) => readFileSync(new URL(`./answers/${name}`, import.meta.url), "utf8");
  const busy = () => ({ status: 401, body: real("busy.txt") });

  it("accepts, without the hash of the document in its CDR", async () => {
    const outcome = await issue(real("accepted.xml"));
    expect(outcome).toMatchObject({
      kind: "accepted",
      observations: [],
      registered: { customerId: "20000000002" },
      receipt: { fileName: `R-${RUC}-01-F001-1.zip` },
    });
    const zip = outcome.kind === "accepted" && outcome.receipt?.zip;
    const cdrText = Object.values(unzipSync(zip || new Uint8Array())).map((bytes) => strFromU8(bytes));
    expect(cdrText.join()).toContain("ha sido aceptada");
    expect(cdrText.join()).not.toContain("DocumentHash");
  });

  it("accepts with observations", async () => {
    expect(await issue(real("observed.xml"))).toMatchObject({ kind: "accepted", observations: [{ code: "4093" }] });
  });

  it("rejects with a fault, not with a CDR, and HTTP 200", async () => {
    expect(await issue({ status: 200, body: real("rejected.xml") })).toMatchObject({
      kind: "rejected",
      issues: [{ code: "3280", message: expect.stringContaining("El importe total del comprobante no coincide") }],
      receipt: null,
    });
  });

  it("says that a notice was processed, or that its ticket does not exist", async () => {
    expect(await sunat(real("void-accepted.xml")).provider.getVoidStatus(boletaRef, "1")).toMatchObject({
      kind: "voided",
      receipt: { fileName: expect.stringMatching(/^R-20000000001-RC-\d{8}-\d+\.zip$/) },
    });
    const unknown = await sunat(real("ticket-unknown.xml")).provider.getVoidStatus(boletaRef, "999");
    expect(unknown).toEqual({ kind: "unknown", issues: [{ code: "0127", message: "El ticket no existe" }] });
  });

  it("tries again when the gateway is busy", async () => {
    const { provider, calls } = sunat(busy(), busy(), real("accepted.xml"));
    expect((await provider.issue(await provider.prepare(factura()))).kind).toBe("accepted");
    expect(new Set(calls.map(({ body }) => body)).size).toBe(1);
  });

  it("takes it for a wrong login when it lasts", async () => {
    const { provider, calls } = sunat(busy(), busy(), busy());
    expect(await provider.issue(await provider.prepare(factura()))).toMatchObject({ kind: "account_blocked" });
    expect(calls).toHaveLength(3);
  });
});

describe("who is on the other side", () => {
  const store = { update: async () => undefined };
  /** Where a provider really sends to, without letting anything out. */
  async function destination(env: Parameters<typeof createProvider>[0]) {
    const provider = createProvider(env, account, store);
    if (!provider) return null;
    const original = globalThis.fetch;
    const calls: { url: string; body: string }[] = [];
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body) });
      throw new Error("Blocked by the test");
    }) as typeof globalThis.fetch;
    try {
      await provider.issue(await provider.prepare(boleta()));
    } finally {
      globalThis.fetch = original;
    }
    return calls;
  }

  it.each(["development", "preview"])("calls nobody in %s, whatever else is set", async (ERP_ENV) => {
    expect(createProvider({ ERP_ENV }, null, store)).toBeInstanceOf(FakeProvider);
    expect(await destination({ ERP_ENV, ERP_SUNAT_PRODUCTION: "on" })).toEqual([]);
  });

  it("calls only the test service in staging, without the company's login", async () => {
    const calls = await destination({ ERP_ENV: "staging", ERP_SUNAT_PRODUCTION: "on" });
    expect(calls).toHaveLength(1);
    expect(new URL(calls?.[0]?.url ?? "").hostname).toBe("e-beta.sunat.gob.pe");
    expect(calls?.[0]?.body).toContain(`${RUC}MODDATOS`);
    expect(calls?.[0]?.body).not.toContain("clave-secreta");
  });

  it("calls the real SUNAT only in production and with its switch", async () => {
    expect(await destination({ ERP_ENV: "production" })).toBeNull();
    expect(await destination({ ERP_ENV: "production", ERP_SUNAT_PRODUCTION: "true" })).toBeNull();
    expect(await destination({ ERP_ENV: "other", ERP_SUNAT_PRODUCTION: "on" })).toBeNull();
    const calls = await destination({ ERP_ENV: "production", ERP_SUNAT_PRODUCTION: "on" });
    expect(calls?.map(({ url }) => new URL(url).hostname)).toEqual(["e-factura.sunat.gob.pe"]);
  });
});
