import { Hono } from "hono";
import { trySendSoon } from "../lib/send-queue";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import { idParamSchema } from "../schemas/fields";
import {
  issueCreditNoteRequestSchema,
  issueSalesDocumentRequestSchema,
  type SalesDocumentResponse,
  type SalesDocumentsResponse,
  salesDocumentListQuerySchema,
} from "../schemas/sales-documents";
import { closeDocumentRequestSchema, type DocumentSendingResponse } from "../schemas/sunat-sending";
import { closeDocument } from "../services/close-document";
import { issueCreditNote } from "../services/credit-notes";
import { getSalesDocument, issueSalesDocument, listSalesDocuments } from "../services/sales-documents";
import { getDocumentSending, retryDocument } from "../services/sunat-sending";
import type { AppEnv } from "../types";

export const salesDocumentRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .get("/", validate("query", salesDocumentListQuerySchema), async (c) => {
    const body: SalesDocumentsResponse = await listSalesDocuments(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("query"),
    );
    return c.json(body);
  })
  .get("/:id", validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const body: SalesDocumentResponse = {
      document: await getSalesDocument(c.get("db"), c.get("tenantId"), c.get("branches"), id),
    };
    return c.json(body);
  })
  .post("/", requireRole("sales"), validate("json", issueSalesDocumentRequestSchema), async (c) => {
    const body = await write(c, (w) => issueSalesDocument(w, c.req.valid("json")), { requireKey: true });
    await trySendSoon(c.env, [{ tenantId: c.get("tenantId"), documentId: body.document.id }]);
    return c.json(body, 201);
  })
  .post(
    "/:id/credit-notes",
    requireRole("owner"),
    validate("param", idParamSchema),
    validate("json", issueCreditNoteRequestSchema),
    async (c) => {
      const body = await write(c, (w) => issueCreditNote(w, c.req.valid("param").id, c.req.valid("json")), {
        requireKey: true,
      });
      await trySendSoon(c.env, [{ tenantId: c.get("tenantId"), documentId: body.document.id }]);
      return c.json(body, 201);
    },
  )
  .get("/:id/sending", requireRole("sales"), validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const sending = await getDocumentSending(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    const body: DocumentSendingResponse = { sending };
    return c.json(body);
  })
  .post("/:id/sending/retry", requireRole("sales"), validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    await trySendSoon(c.env, [await write(c, (w) => retryDocument(w, id))]);
    const sending = await getDocumentSending(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    const body: DocumentSendingResponse = { sending };
    return c.json(body, 202);
  })
  .post(
    "/:id/close",
    requireRole("owner"),
    validate("param", idParamSchema),
    validate("json", closeDocumentRequestSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      await write(c, (w) => closeDocument(w, id, c.req.valid("json")));
      const sending = await getDocumentSending(c.get("db"), c.get("tenantId"), c.get("branches"), id);
      const body: DocumentSendingResponse = { sending };
      return c.json(body);
    },
  );
