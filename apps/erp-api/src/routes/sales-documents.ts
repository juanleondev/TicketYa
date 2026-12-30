import { Hono } from "hono";
import { trySendSoon } from "../lib/send-queue";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import { issueSalesDocumentRequestSchema, salesDocumentParamSchema } from "../schemas/sales-documents";
import type { DocumentSendingResponse } from "../schemas/sunat-sending";
import { issueSalesDocument } from "../services/sales-documents";
import { getDocumentSending, retryDocument } from "../services/sunat-sending";
import type { AppEnv } from "../types";

export const salesDocumentRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .post("/", requireRole("sales"), validate("json", issueSalesDocumentRequestSchema), async (c) => {
    const body = await write(c, (w) => issueSalesDocument(w, c.req.valid("json")), { requireKey: true });
    await trySendSoon(c.env, [{ tenantId: c.get("tenantId"), documentId: body.document.id }]);
    return c.json(body, 201);
  })
  .get("/:id/sending", requireRole("sales"), validate("param", salesDocumentParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const sending = await getDocumentSending(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    const body: DocumentSendingResponse = { sending };
    return c.json(body);
  })
  .post("/:id/sending/retry", requireRole("sales"), validate("param", salesDocumentParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    await trySendSoon(c.env, [await write(c, (w) => retryDocument(w, id))]);
    const sending = await getDocumentSending(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    const body: DocumentSendingResponse = { sending };
    return c.json(body, 202);
  });
