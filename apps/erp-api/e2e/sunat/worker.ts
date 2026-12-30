import { Hono } from "hono";
import { type DocumentRef, InvalidRequestError, parseRequest } from "../../src/einvoicing/provider";
import { type IssueRequestInput, issueRequestSchema, type VoidRequestInput } from "../../src/einvoicing/request";
import { InvalidCertificateError, readCertificate } from "../../src/einvoicing/sunat/certificate";
import { SunatProvider } from "../../src/einvoicing/sunat/provider";
import { sign } from "../../src/einvoicing/sunat/sign";
import { buildDocument } from "../../src/einvoicing/sunat/ubl";
import { RUC } from "../../test/einvoicing/samples";

/** The file goes in base64. */
export type SignBody = { pfx: string; password: string; request: IssueRequestInput };

export type SendBody = Omit<SignBody, "request"> & {
  /** URL of the stand-in for SUNAT. */
  sunat: string;
  timeoutMs?: number;
  action:
    | { do: "issue"; request: IssueRequestInput }
    | { do: "void"; request: VoidRequestInput }
    | { do: "status"; ref: DocumentRef }
    | { do: "void_status"; ref: DocumentRef; ticket?: string };
};

const app = new Hono()
  .get("/api/health", (c) => c.json({ ok: true }))
  .post("/sign", async (c) => {
    const { pfx, password, request } = await c.req.json<SignBody>();
    const certificate = readCertificate(Buffer.from(pfx, "base64"), password);
    return c.json(await sign(buildDocument(parseRequest(issueRequestSchema, request)), certificate));
  })
  .post("/send", async (c) => {
    const { pfx, password, sunat, action, timeoutMs = 5000 } = await c.req.json<SendBody>();
    // Only the stand-in that the tests start. This Worker must never call anyone else.
    if (new URL(sunat).hostname !== "127.0.0.1") return c.json({ error: "Not the stand-in" }, 400);
    const certificate = readCertificate(Buffer.from(pfx, "base64"), password);
    const login = { ruc: RUC, user: "USUARIO1", password: "clave & <secreta>" };
    const provider = new SunatProvider({ login, certificate }, { bill: sunat, consult: sunat }, { timeoutMs });
    switch (action.do) {
      case "issue":
        return c.json(await provider.issue(await provider.prepare(action.request)));
      case "void":
        return c.json(await provider.void(await provider.prepareVoid(action.request)));
      case "status":
        return c.json(await provider.getStatus(action.ref));
      case "void_status":
        return c.json(await provider.getVoidStatus(action.ref, action.ticket));
    }
  })
  .onError((error, c) => {
    if (error instanceof InvalidCertificateError) return c.json({ error: error.reason }, 400);
    if (error instanceof InvalidRequestError) return c.json({ error: error.issues }, 400);
    return c.json({ error: String(error) }, 500);
  });

export default app;
