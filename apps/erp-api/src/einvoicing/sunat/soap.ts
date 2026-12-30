import { Buffer } from "node:buffer";
import { decodeXml, elements, textOf } from "./read-xml";
import { el, text } from "./xml";

/** The company's secondary SOL user. It is a secret: never write it to a log, an error or an answer of the API. */
export type SolLogin = { ruc: string; user: string; password: string };

export type Answer =
  /** What is inside the answer of the method. */
  | { kind: "result"; xml: string }
  /** `code` has 4 digits, or is empty if SUNAT did not give one. */
  | { kind: "fault"; code: string; message: string; status: number }
  /** No SOAP in the answer: usually a page of a proxy in front of SUNAT. */
  | { kind: "http"; status: number }
  /** Time ran out or the connection was cut: SUNAT may have done what we asked. */
  | { kind: "no_answer" };

export type Transport = { fetch: typeof fetch; timeoutMs: number };
export type SoapTransport = Transport & {
  /** How long to wait before each new try of a call that SUNAT's gateway did not let in. */
  busyDelaysMs: number[];
};

const WSSE = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd";
const PASSWORD_TEXT = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText";

/**
 * Calls a method of SUNAT's web services. It never throws: not knowing what happened is an answer too.
 *
 * With many calls at once, the gateway in front of SUNAT answers some with a bare HTTP 401, without SOAP. That one
 * never reached SUNAT, so it goes again. If it lasts, it is taken for a wrong login, which stops the whole business.
 */
export async function callSunat(...call: Parameters<typeof callOnce>): Promise<Answer> {
  const { busyDelaysMs } = call[4];
  let answer = await callOnce(...call);
  for (const delay of busyDelaysMs) {
    if (answer.kind !== "http" || answer.status !== 401) break;
    // Not all of them at the same time again.
    await new Promise((resolve) => setTimeout(resolve, delay * (1 + Math.random())));
    answer = await callOnce(...call);
  }
  return answer;
}

async function callOnce(
  url: string,
  method: string,
  parameters: Record<string, string>,
  login: SolLogin,
  transport: SoapTransport,
): Promise<Answer> {
  // Outside the `try`: a mistake of ours must not look like SUNAT's silence.
  const init: RequestInit = {
    method: "POST",
    headers: { "content-type": "text/xml; charset=utf-8", soapaction: `"urn:${method}"` },
    body: envelope(method, parameters, login),
    // The login must not follow a redirect to somewhere else.
    redirect: "manual",
    signal: AbortSignal.timeout(transport.timeoutMs),
  };
  let status: number;
  let xml: string;
  try {
    const response = await transport.fetch(url, init);
    status = response.status;
    xml = decodeXml(new Uint8Array(await response.arrayBuffer()));
  } catch {
    return { kind: "no_answer" };
  }
  const [fault] = elements(xml, "Fault");
  if (fault !== undefined) return readFault(fault, status);
  const [result] = elements(xml, `${method}Response`);
  return status === 200 && result !== undefined ? { kind: "result", xml: result } : { kind: "http", status };
}

/** The code is at the end of `faultcode` ("soap-env:Client.0402") or is the whole `faultstring`. */
function readFault(fault: string, status: number): Answer {
  const faultCode = textOf(fault, "faultcode") ?? "";
  const faultString = textOf(fault, "faultstring") ?? "";
  const code = /(?:^|[.:])(\d{1,4})$/.exec(faultCode)?.[1] ?? /^\d{1,4}$/.exec(faultString)?.[0];
  const detail = textOf(fault, "message") ?? textOf(fault, "detail");
  const message = /^\d*$/.test(faultString) ? (detail ?? faultString) : faultString;
  return { kind: "fault", code: code?.padStart(4, "0") ?? "", message: (message || faultCode).slice(0, 500), status };
}

function envelope(method: string, parameters: Record<string, string>, { ruc, user, password }: SolLogin): string {
  const token = el(
    "wsse:UsernameToken",
    text("wsse:Username", ruc + user),
    text("wsse:Password", password, { Type: PASSWORD_TEXT }),
  );
  const body = el(`ser:${method}`, ...Object.entries(parameters).map(([name, value]) => text(name, value)));
  return (
    `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ser="http://service.sunat.gob.pe" xmlns:wsse="${WSSE}">` +
    `${el("soapenv:Header", el("wsse:Security", token))}${el("soapenv:Body", body)}</soapenv:Envelope>`
  );
}

export const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
