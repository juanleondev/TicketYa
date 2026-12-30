import { createHash } from "node:crypto";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGuideProvider } from "../../src/einvoicing/create";
import { FakeGuideProvider } from "../../src/einvoicing/fake-guide";
import { InvalidRequestError } from "../../src/einvoicing/provider";
import { guideQrOf } from "../../src/einvoicing/sunat/cdr";
import { readCertificate } from "../../src/einvoicing/sunat/certificate";
import { SunatGuideProvider } from "../../src/einvoicing/sunat/guide-provider";
import { newPfx } from "./certificates";
import { guide, issuer, RUC } from "./samples";
import { cdr } from "./sunat-answers";
import { hasValidSignature } from "./verify";

const SECRETS = ["clave & sol", "secreto+/=="];
const account = {
  login: { ruc: RUC, user: "USUARIO1", password: "clave & sol" },
  certificate: readCertificate(newPfx("x"), "x"),
  guides: { clientId: "11111111-2222-3333-4444-555555555555", clientSecret: "secreto+/==" },
};
const endpoints = { login: "https://login.test/", guides: "https://guides.test/", scope: "https://scope.test" };
const name = `${RUC}-09-T001-1`;

/** SUNAT's answers, written by us from its manual: none was copied from the real service. */
type Reply = { status?: number; body: unknown } | Error;
const token = { body: { access_token: "token-1", token_type: "JWT", expires_in: 3600 } };
const received = { body: { numTicket: "ticket-1", fecRecepcion: "2026-12-30T10:00:00" } };
const errors = (status: number, ...list: [string, string][]) => ({
  status,
  body: { cod: String(status), msg: "Error", errors: list.map(([cod, msg]) => ({ cod, msg })) },
});

/** An adapter whose SUNAT gives these answers, in order. */
function sunat(...replies: Reply[]) {
  const calls: { url: string; init: RequestInit; body: string }[] = [];
  const fetch = async (url: unknown, init: RequestInit = {}) => {
    calls.push({ url: String(url), init, body: String(init.body) });
    const reply = replies.shift();
    if (reply === undefined) throw new Error("Unexpected call");
    if (reply instanceof Error) throw reply;
    const { status = 200, body } = reply;
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
  return { calls, provider: new SunatGuideProvider(account, endpoints, { fetch: fetch as typeof globalThis.fetch }) };
}
const payload = await sunat().provider.prepare(guide());
const send = (...replies: Reply[]) => sunat(...replies).provider.send(payload);
const ask = (reply: Reply) => sunat(token, reply).provider.getTicket("ticket-1", payload);

afterEach(() => {
  vi.useRealTimers();
});

describe("sending a guide", () => {
  it("asks for a token and sends the signed file in a ZIP, with its hash", async () => {
    const { provider, calls } = sunat(token, received);
    expect(hasValidSignature(payload.xml)).toBe(true);
    expect(await provider.send(payload)).toEqual({ kind: "received", ticket: "ticket-1" });

    const [login, sent] = calls;
    expect(login?.url).toBe(`https://login.test/${account.guides.clientId}/oauth2/token/`);
    expect(login?.init).toMatchObject({
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    expect(Object.fromEntries(new URLSearchParams(login?.body))).toEqual({
      grant_type: "password",
      scope: "https://scope.test",
      client_id: account.guides.clientId,
      client_secret: "secreto+/==",
      username: `${RUC}USUARIO1`,
      password: "clave & sol",
    });

    expect(sent?.url).toBe(`https://guides.test/${name}`);
    expect(sent?.init).toMatchObject({
      method: "POST",
      redirect: "manual",
      headers: { authorization: "Bearer token-1", "content-type": "application/json" },
    });
    const { archivo } = JSON.parse(sent?.body ?? "");
    const zip = Buffer.from(archivo.arcGreZip, "base64");
    expect(archivo.nomArchivo).toBe(`${name}.zip`);
    expect(archivo.hashZip).toBe(createHash("sha256").update(zip).digest("hex"));
    expect(Object.entries(unzipSync(zip)).map(([file, bytes]) => [file, strFromU8(bytes)])).toEqual([
      [`${name}.xml`, payload.xml],
    ]);
  });

  it("uses a token until just before it ends", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { provider, calls } = sunat(token, received, received, token, received);
    await provider.send(payload);
    vi.advanceTimersByTime(58 * 60_000);
    await provider.send(payload);
    expect(calls).toHaveLength(3);
    vi.advanceTimersByTime(60_000);
    expect(await provider.send(payload)).toMatchObject({ kind: "received" });
    expect(calls).toHaveLength(5);
  });

  it("logs in again once if SUNAT ends a token before its time", async () => {
    const no = { status: 401, body: {} };
    const { provider, calls } = sunat(token, received, no, token, received, no, token, no);
    await provider.send(payload);
    expect(await provider.send(payload)).toMatchObject({ kind: "received" });
    expect(calls).toHaveLength(5);
    expect(await provider.send(payload)).toMatchObject({ kind: "account_blocked" });
    expect(calls).toHaveLength(8);
  });

  it("logs in again also when two calls find out at once", async () => {
    let valid = 1;
    let given = 1;
    const fetch = async (url: unknown, init: RequestInit = {}) => {
      if (String(url).startsWith(endpoints.login))
        return Response.json({ access_token: `t${given++}`, expires_in: 3600 });
      const sent = Number(new Headers(init.headers).get("authorization")?.replace("Bearer t", ""));
      return sent >= valid ? Response.json({ numTicket: "ticket-1" }) : Response.json({}, { status: 401 });
    };
    const provider = new SunatGuideProvider(account, endpoints, { fetch: fetch as typeof globalThis.fetch });
    await provider.send(payload);
    valid = 2;
    const both = await Promise.all([provider.send(payload), provider.send(payload)]);
    expect(both.map(({ kind }) => kind)).toEqual(["received", "received"]);
  });

  it.each<[string, Reply, object]>([
    ["HTTP 400", { status: 400, body: { error: "invalid_grant" } }, { kind: "account_blocked" }],
    ["HTTP 401", { status: 401, body: {} }, { kind: "account_blocked", issues: [{ code: "HTTP_401" }] }],
    ["HTTP 404 of SUNAT", { status: 404, body: { error: "invalid_client" } }, { kind: "account_blocked" }],
    ["HTTP 404 of someone else", { status: 404, body: "<html>" }, { kind: "not_reported", retryable: true }],
    ["HTTP 429", { status: 429, body: "" }, { kind: "not_reported", retryable: true }],
    ["HTTP 503", { status: 503, body: "<html>" }, { kind: "not_reported", retryable: true }],
    ["a redirect", { status: 302, body: "" }, { kind: "not_reported", retryable: true }],
    ["no token", { body: {} }, { kind: "not_reported", retryable: true }],
    ["no answer", new Error("cut"), { kind: "not_reported", retryable: true, issues: [{ code: "NO_ANSWER" }] }],
  ])("sends nothing without a token: %s", async (_, reply, expected) => {
    const { provider, calls } = sunat(reply);
    expect(await provider.send(payload)).toMatchObject(expected);
    expect(calls).toHaveLength(1);
  });

  it("does not repeat what SUNAT says about the login", async () => {
    const echo = {
      error: "access_denied",
      error_description: `${account.login.password} ${account.guides.clientSecret}`,
    };
    const outcome = JSON.stringify(await send({ status: 400, body: echo }));
    for (const secret of SECRETS) expect(outcome).not.toContain(secret);
  });

  it.each<[string, Reply, object]>([
    ["no answer", new Error("cut"), { kind: "unknown", issues: [{ code: "NO_ANSWER" }] }],
    ["HTTP 500", { status: 500, body: { cod: "500", msg: "Error interno" } }, { kind: "unknown" }],
    ["HTTP 503 with a page", { status: 503, body: "<html>" }, { kind: "unknown", issues: [{ code: "HTTP_503" }] }],
    ["HTTP 408", { status: 408, body: "" }, { kind: "unknown" }],
    ["200 without a ticket", { body: {} }, { kind: "unknown", issues: [{ code: "UNREADABLE" }] }],
    ["200 that is not JSON", { body: "<html>" }, { kind: "unknown", issues: [{ code: "UNREADABLE" }] }],
    ["200 with null", { body: null }, { kind: "unknown" }],
    ["a numeric ticket", { body: { numTicket: 123 } }, { kind: "received", ticket: "123" }],
    ["HTTP 401", { status: 401, body: {} }, { kind: "account_blocked" }],
    ["HTTP 403", { status: 403, body: { cod: "403", msg: "Prohibido" } }, { kind: "account_blocked" }],
    ["HTTP 429", { status: 429, body: "" }, { kind: "not_reported", retryable: true }],
    [
      "HTTP 404 without a code",
      { status: 404, body: { cod: "404", msg: "No encontrado" } },
      { kind: "not_reported", retryable: true, issues: [{ code: "HTTP_404", message: "No encontrado" }] },
    ],
    [
      "HTTP 422: the file",
      errors(422, ["1001", "Uno"], ["0306", "Dos"]),
      {
        kind: "not_reported",
        retryable: false,
        issues: [
          { code: "1001", message: "Uno" },
          { code: "0306", message: "Dos" },
        ],
      },
    ],
    [
      "HTTP 422 with the other names",
      { status: 422, body: { errors: [{ codError: "2554", desError: "Destinatario" }] } },
      { kind: "rejected", issues: [{ code: "2554", message: "Destinatario" }], receipt: null },
    ],
    [
      "sent before, among other errors",
      errors(422, ["2554", "Uno"], ["1033", "Ya registrado"]),
      { kind: "already_registered", invalid: false, issues: [{ code: "2554" }, { code: "1033" }] },
    ],
    [
      "in process, among others",
      errors(422, ["2554", "Uno"], ["2325", "Dos"], ["0140", "En proceso"]),
      { kind: "unknown" },
    ],
    [
      "voided, among others",
      errors(422, ["1033", "Uno"], ["1032", "Dos"]),
      { kind: "already_registered", invalid: true },
    ],
    [
      "several errors, the first of our table",
      errors(422, ["4000", "Nota"], ["2554", "Uno"], ["1001", "Dos"]),
      { kind: "not_reported", retryable: false, issues: [{ code: "4000" }, { code: "2554" }, { code: "1001" }] },
    ],
    [
      "the certificate, among others",
      errors(422, ["1001", "Uno"], ["2325", "Certificado"]),
      { kind: "account_blocked" },
    ],
    ["the certificate", errors(422, ["2325", "Certificado"]), { kind: "account_blocked" }],
    ["in process, without a ticket", errors(422, ["0140", "En proceso"]), { kind: "unknown" }],
  ])("understands %s", async (_, reply, expected) => {
    expect(await send(token, reply)).toMatchObject(expected);
  });

  it("refuses the guide of another company", async () => {
    const { provider, calls } = sunat();
    const other = guide({ issuer: { ...issuer, ruc: "20999999991" } });
    await expect(provider.prepare(other)).rejects.toThrow(InvalidRequestError);
    await expect(provider.send({ ...payload, fileName: "20999999991-09-T001-1" })).rejects.toThrow(InvalidRequestError);
    expect(calls).toHaveLength(0);
  });
});

describe("asking for a ticket", () => {
  const answer = (code: string, options?: { id?: string }) => cdr(code, { id: options?.id ?? "T001-1", name });

  it("asks for it by its name, with a token", async () => {
    const { provider, calls } = sunat(token, { body: { codRespuesta: "98" } });
    expect(await provider.getTicket("a/b", payload)).toEqual({ kind: "processing" });
    expect(calls[1]).toMatchObject({
      url: "https://guides.test/envios/a%2Fb",
      init: { method: "GET", redirect: "manual", headers: { authorization: "Bearer token-1" } },
    });
    expect(calls[1]?.init.body).toBeUndefined();
  });

  const failed = (numError: string, desError = "Texto") => ({ numError, desError });
  it.each<[string, Reply, object]>([
    [
      "accepted",
      { body: { codRespuesta: "0", arcCdr: answer("0"), indCdrGenerado: "1" } },
      { kind: "accepted", registered: { hash: payload.hash }, receipt: { fileName: `R-${name}.zip` } },
    ],
    ["0 as a number", { body: { codRespuesta: 0, arcCdr: answer("0") } }, { kind: "accepted" }],
    ["0 without its CDR", { body: { codRespuesta: "0" } }, { kind: "unknown", issues: [{ code: "UNREADABLE" }] }],
    [
      "0 with the CDR of another guide",
      { body: { codRespuesta: "0", arcCdr: answer("0", { id: "T001-2" }) } },
      { kind: "unknown", receipt: { fileName: `R-${name}.zip` } },
    ],
    [
      "99 with a CDR",
      { body: { codRespuesta: "99", arcCdr: answer("2554"), indCdrGenerado: "1", error: failed("2554") } },
      { kind: "rejected", issues: [{ code: "2554" }], receipt: { fileName: `R-${name}.zip` } },
    ],
    [
      "99 with a CDR that accepts it",
      { body: { codRespuesta: "99", arcCdr: answer("0"), error: failed("2554") } },
      { kind: "unknown", receipt: { fileName: `R-${name}.zip` } },
    ],
    [
      "99 without a CDR",
      { body: { codRespuesta: "99", indCdrGenerado: "0", error: failed("1001") } },
      { kind: "not_reported", retryable: false, issues: [{ code: "1001", message: "Texto" }] },
    ],
    [
      "99 for the account: asking again would say the same",
      { body: { codRespuesta: "99", indCdrGenerado: "0", error: failed("0111") } },
      { kind: "account_blocked", ended: true },
    ],
    [
      "99 without the CDR that it says there is",
      { body: { codRespuesta: "99", indCdrGenerado: "1", error: failed("2554") } },
      { kind: "unknown", issues: [{ code: "2554" }, { code: "UNREADABLE" }] },
    ],
    [
      "99: sent before",
      { body: { codRespuesta: "99", error: failed("1033") } },
      { kind: "already_registered", invalid: false },
    ],
    [
      "99: SUNAT failed",
      { body: { codRespuesta: "99", error: failed("0200") } },
      { kind: "not_reported", retryable: true, issues: [{ code: "0200" }] },
    ],
    ["99: no such ticket", { body: { codRespuesta: "99", error: failed("127") } }, { kind: "not_found" }],
    ["98 with zeros", { body: { codRespuesta: "0098" } }, { kind: "processing" }],
    ["nothing", { body: {} }, { kind: "unknown" }],
    ["99 without a reason", { body: { codRespuesta: "99" } }, { kind: "unknown" }],
    ["a code it does not know", { body: { codRespuesta: "50", error: failed("1001") } }, { kind: "unknown" }],
    ["HTTP 404 of SUNAT", { status: 404, body: { cod: "404", msg: "No existe" } }, { kind: "not_found" }],
    ["HTTP 404 of someone else", { status: 404, body: "<html>" }, { kind: "unknown", issues: [{ code: "HTTP_404" }] }],
    ["HTTP 422: no such ticket", errors(422, ["0127", "No existe"]), { kind: "not_found" }],
    ["HTTP 422", errors(422, ["1001", "Uno"]), { kind: "unknown", issues: [{ code: "1001" }] }],
    ["HTTP 401", { status: 401, body: {} }, { kind: "account_blocked" }],
    ["HTTP 500", { status: 500, body: "" }, { kind: "unknown", issues: [{ code: "HTTP_500" }] }],
    ["no answer", new Error("cut"), { kind: "unknown" }],
  ])("understands %s", async (_, reply, expected) => {
    expect(await ask(reply)).toMatchObject(expected);
  });

  it("says nothing about the guide without a token", async () => {
    const { provider } = sunat({ status: 503, body: "" }, { status: 400, body: {} });
    expect(await provider.getTicket("1", payload)).toMatchObject({ kind: "unknown" });
    expect(await provider.getTicket("1", payload)).toMatchObject({ kind: "account_blocked" });
  });
});

describe("the QR of a guide", () => {
  const ADDRESS = "https://e-factura.sunat.gob.pe/v1/contribuyente/gre/comprobantes/descargaqr?hashqr=aB1%2Bc/d+e%3D";
  const zipOf = (xml: string, name = "R-1.xml") => zipSync({ [name]: strToU8(xml) });
  it.each([
    ["as text", `<a xmlns="http://www.sunat.gob.pe/x"><b>${ADDRESS}</b><c>Otro</c></a>`, ADDRESS],
    ["as CDATA", `<a><b><![CDATA[${ADDRESS}&v=1]]></b></a>`, `${ADDRESS}&v=1`],
    ["with an escaped &", `<a><b>${ADDRESS}&amp;v=1</b></a>`, `${ADDRESS}&v=1`],
    ["without one", "<a><b>https://e-factura.sunat.gob.pe/otra</b></a>", null],
    [
      "of somebody else",
      "<a>https://sunat.gob.pe.example.com/x?hashqr=1</a><b>https://notsunat.gob.pe/?hashqr=1</b>",
      null,
    ],
  ])("%s", (_, xml, qr) => {
    expect(guideQrOf(zipOf(xml))).toBe(qr);
  });
  it("is not there in what is not a CDR", () => {
    expect(guideQrOf(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(guideQrOf(zipOf(ADDRESS, "R-1.txt"))).toBeNull();
  });
});

describe("where guides go", () => {
  const store = { update: async () => undefined };
  const all = { ERP_SUNAT_PRODUCTION: "on", ERP_SUNAT_GUIDES_PRODUCTION: "on" };

  it.each(["development", "preview"])("to the fake in %s, whatever else is set", (ERP_ENV) => {
    expect(createGuideProvider({ ERP_ENV, ...all }, account, store)).toBeInstanceOf(FakeGuideProvider);
    expect(createGuideProvider({ ERP_ENV }, null, store)).toBeInstanceOf(FakeGuideProvider);
  });

  it("nowhere in staging, nor in production without their own switch", () => {
    const off = [
      { ERP_ENV: "staging", ...all },
      { ERP_ENV: "other", ...all },
      { ERP_ENV: "production" },
      { ERP_ENV: "production", ERP_SUNAT_PRODUCTION: "on" },
      { ERP_ENV: "production", ERP_SUNAT_GUIDES_PRODUCTION: "true" },
    ];
    for (const env of off) expect(createGuideProvider(env, account, store)).toBeNull();
    expect(createGuideProvider({ ERP_ENV: "production", ...all }, null, store)).toBeNull();
  });

  it("to SUNAT in production with it", async () => {
    const provider = createGuideProvider({ ERP_ENV: "production", ERP_SUNAT_GUIDES_PRODUCTION: "on" }, account, store);
    const original = globalThis.fetch;
    const urls: string[] = [];
    const replies: Reply[] = [token, new Error("Blocked by the test")];
    globalThis.fetch = (async (url: unknown) => {
      urls.push(String(url));
      const reply = replies.shift();
      if (!reply || reply instanceof Error) throw reply;
      return Response.json(reply.body);
    }) as typeof globalThis.fetch;
    try {
      await provider?.send(payload);
    } finally {
      globalThis.fetch = original;
    }
    expect(urls).toEqual([
      `https://api-seguridad.sunat.gob.pe/v1/clientessol/${account.guides.clientId}/oauth2/token/`,
      `https://api-cpe.sunat.gob.pe/v1/contribuyente/gem/comprobantes/${name}`,
    ]);
  });
});
