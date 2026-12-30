import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import type { DocumentRef } from "../../src/einvoicing/provider";
import { newOpensslPfx } from "../../test/einvoicing/certificates";
import {
  boleta,
  creditNote,
  factura,
  fullFactura,
  RUC,
  voidBoletas,
  voidFacturas,
} from "../../test/einvoicing/samples";
import { cdr, fault, result } from "../../test/einvoicing/sunat-answers";
import { hasValidSignature } from "../../test/einvoicing/verify";
import type { SendBody } from "./worker";

// The adapter inside workerd against a stand-in for SUNAT, over real HTTP. The stand-in is ours:
// that it takes a document does not mean that SUNAT would.
const pfx = Buffer.from(newOpensslPfx("x")).toString("base64");
const ref: DocumentRef = { issuerRuc: RUC, type: "factura", series: "F001", number: 1 };

/** Null: it never answers. */
type Reply = { status?: number; body: string; location?: string } | null;

async function standIn(reply: (method: string, body: string) => Reply) {
  const calls: { method: string; body: string }[] = [];
  const server: Server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request.setEncoding("utf8")) body += chunk;
    const method = String(request.headers.soapaction).replace(/"|urn:/g, "");
    calls.push({ method, body });
    const answer = reply(method, body);
    if (!answer) return;
    const status = answer.status ?? (answer.body.includes(":Fault>") ? 500 : 200);
    response.writeHead(status, { "content-type": "text/xml", ...(answer.location && { location: answer.location }) });
    response.end(answer.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return { calls, close, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/billService` };
}

/** The file that arrived, taken out of its ZIP. */
function received(body: string): { name: string; xml: string } {
  const files = unzipSync(Buffer.from(/<contentFile>(.+?)</.exec(body)?.[1] ?? "", "base64"));
  const [[name, bytes] = ["", new Uint8Array()]] = Object.entries(files);
  return { name, xml: strFromU8(bytes) };
}

test.describe("sending to SUNAT from workerd", () => {
  async function run(reply: Parameters<typeof standIn>[0], action: SendBody["action"], timeoutMs?: number) {
    const sunat = await standIn(reply);
    try {
      const data: SendBody = { pfx, password: "x", sunat: sunat.url, action, timeoutMs };
      const url = `${test.info().config.metadata.sunatUrl}/send`;
      const response = await fetch(url, { method: "POST", body: JSON.stringify(data) });
      expect(response.status).toBe(200);
      return { outcome: (await response.json()) as { kind: string }, calls: sunat.calls };
    } finally {
      await sunat.close();
    }
  }

  for (const request of [factura(), fullFactura(), boleta(), creditNote()]) {
    const id = `${request.series}-${request.number}`;
    test(`sends ${request.type} ${id} with a valid signature`, async () => {
      const { outcome, calls } = await run(
        () => ({ body: result("sendBill", `<applicationResponse>${cdr("0", { id })}</applicationResponse>`) }),
        { do: "issue", request },
      );
      expect(outcome).toMatchObject({ kind: "accepted", receipt: { fileName: expect.stringContaining(id) } });
      expect(calls.map(({ method }) => method)).toEqual(["sendBill"]);
      const { name, xml } = received(calls[0]?.body ?? "");
      expect(name).toMatch(new RegExp(`^${RUC}-\\d\\d-${id}\\.xml$`));
      expect(hasValidSignature(xml)).toBe(true);
      expect(calls[0]?.body).toContain(">clave &amp; &lt;secreta&gt;</wsse:Password>");
    });
  }

  test("tells apart a rejection, a fault and a server that fails", async () => {
    const action = { do: "issue", request: factura() } as const;
    const rejected = await run(
      () => ({ body: result("sendBill", `<applicationResponse>${cdr("2017")}</applicationResponse>`) }),
      action,
    );
    expect(rejected.outcome).toMatchObject({ kind: "rejected", issues: [{ code: "2017" }] });
    expect((await run(() => ({ body: fault("1033") }), action)).outcome).toMatchObject({ kind: "already_registered" });
    expect((await run(() => ({ status: 502, body: "<html>" }), action)).outcome).toMatchObject({ kind: "unknown" });
  });

  test("does not wait forever, nor says that the document did not arrive", async () => {
    const { outcome, calls } = await run(() => null, { do: "issue", request: factura() }, 500);
    expect(outcome).toMatchObject({ kind: "unknown", issues: [{ code: "NO_ANSWER" }] });
    expect(calls).toHaveLength(1);
  });

  test("does not take the login to another place", async () => {
    const other = await standIn(() => ({ body: "" }));
    try {
      const reply = () => ({ status: 307, body: "", location: other.url });
      expect((await run(reply, { do: "issue", request: factura() })).outcome.kind).toBe("unknown");
      expect(other.calls).toHaveLength(0);
    } finally {
      await other.close();
    }
  });

  test("looks a factura up, with its receipt", async () => {
    const { outcome, calls } = await run(
      (method) => ({
        body:
          method === "getStatus"
            ? result(method, "<status><statusCode>0001</statusCode></status>")
            : result(method, `<statusCdr><content>${cdr("0", { hash: "abc=" })}</content></statusCdr>`),
      }),
      { do: "status", ref },
    );
    expect(outcome).toMatchObject({ kind: "accepted", registered: { hash: "abc=" } });
    expect(calls.map(({ method }) => method)).toEqual(["getStatus", "getStatusCdr"]);
  });

  for (const request of [voidFacturas(), voidBoletas()]) {
    test(`voids ${request.type}s: ticket first, answer later`, async () => {
      const sent = await run(() => ({ body: result("sendSummary", "<ticket>77</ticket>") }), { do: "void", request });
      expect(sent.outcome).toEqual({ kind: "processing", ticket: "77" });
      expect(hasValidSignature(received(sent.calls[0]?.body ?? "").xml)).toBe(true);
      const ask = (code: string, content: string) =>
        run(
          (method) => ({
            body: result(method, `<status><content>${content}</content><statusCode>${code}</statusCode></status>`),
          }),
          { do: "void_status", ref, ticket: "77" },
        );
      expect((await ask("98", "")).outcome).toMatchObject({ kind: "processing" });
      expect((await ask("0", cdr("0", { id: "RA-20261230-1" }))).outcome).toMatchObject({ kind: "voided" });
    });
  }
});
