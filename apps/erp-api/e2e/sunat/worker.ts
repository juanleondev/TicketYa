import { Hono } from "hono";
import { InvalidRequestError, parseRequest } from "../../src/einvoicing/provider";
import { type IssueRequestInput, issueRequestSchema } from "../../src/einvoicing/request";
import { InvalidCertificateError, readCertificate } from "../../src/einvoicing/sunat/certificate";
import { sign } from "../../src/einvoicing/sunat/sign";
import { buildDocument } from "../../src/einvoicing/sunat/ubl";

/** The file goes in base64. */
export type SignBody = { pfx: string; password: string; request: IssueRequestInput };

const app = new Hono()
  .get("/api/health", (c) => c.json({ ok: true }))
  .post("/sign", async (c) => {
    const { pfx, password, request } = await c.req.json<SignBody>();
    const certificate = readCertificate(Buffer.from(pfx, "base64"), password);
    return c.json(await sign(buildDocument(parseRequest(issueRequestSchema, request)), certificate));
  })
  .onError((error, c) => {
    if (error instanceof InvalidCertificateError) return c.json({ error: error.reason }, 400);
    if (error instanceof InvalidRequestError) return c.json({ error: error.issues }, 400);
    return c.json({ error: String(error) }, 500);
  });

export default app;
