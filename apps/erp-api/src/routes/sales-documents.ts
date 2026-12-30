import { Hono } from "hono";
import { download } from "../lib/download";
import { isOurToken, newToken } from "../lib/secrets";
import { trySendSoon } from "../lib/send-queue";
import { validate } from "../lib/validator";
import { announceSales, write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import type { ToSendResponse } from "../schemas/despatch-guides";
import {
  addDeliveryRequestSchema,
  type DeliveriesResponse,
  type DeliveryResponse,
} from "../schemas/document-deliveries";
import type { DocumentLinkResponse } from "../schemas/document-links";
import { idParamSchema } from "../schemas/fields";
import {
  type CreditableResponse,
  issueCreditNoteRequestSchema,
  issueSalesDocumentRequestSchema,
  type SalesDocumentResponse,
  type SalesDocumentsResponse,
  type SalesVoidResponse,
  salesDocumentListQuerySchema,
  searchSalesDocumentsRequestSchema,
  voidSalesDocumentRequestSchema,
} from "../schemas/sales-documents";
import {
  closeDocumentRequestSchema,
  closeVoidRequestSchema,
  type DocumentSendingResponse,
} from "../schemas/sunat-sending";
import { closeDocument } from "../services/close-document";
import { closeVoid } from "../services/close-void";
import { getCreditable, issueCreditNote } from "../services/credit-notes";
import { getToSend } from "../services/despatch-guides";
import { addDelivery, listDeliveries } from "../services/document-deliveries";
import { createLink, findLink, LINK_TOKEN, turnOffLink } from "../services/document-links";
import { tryFollow } from "../services/register-sale-follow";
import { getSalesDocument, issueSalesDocument, listSalesDocuments } from "../services/sales-documents";
import { requestVoid } from "../services/sales-voids";
import {
  getDocumentSending,
  getReceipt,
  getSentFile,
  getVoidSending,
  retryDocument,
  retryVoid,
} from "../services/sunat-sending";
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
  .post("/search", validate("json", searchSalesDocumentsRequestSchema), async (c) => {
    const body: SalesDocumentsResponse = await listSalesDocuments(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("json"),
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
  .get("/:id/creditable", requireRole("owner"), validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const body: CreditableResponse = await getCreditable(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    return c.json(body);
  })
  .get("/:id/to-send", requireRole("sales", "warehouse"), validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const body: ToSendResponse = await getToSend(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    return c.json(body);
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
  .post(
    "/:id/void",
    requireRole("owner"),
    validate("param", idParamSchema),
    validate("json", voidSalesDocumentRequestSchema),
    async (c) => {
      const { id, ...body } = await write(c, (w) => requestVoid(w, c.req.valid("param").id, c.req.valid("json")), {
        requireKey: true,
      });
      await trySendSoon(c.env, [{ tenantId: c.get("tenantId"), voidId: id }]);
      return c.json(body satisfies SalesVoidResponse, 201);
    },
  )
  .get("/:id/void/sending", requireRole("sales", "accountant"), validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const sending = await getVoidSending(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    const body: DocumentSendingResponse = { sending };
    return c.json(body);
  })
  .post("/:id/void/sending/retry", requireRole("owner"), validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    await trySendSoon(c.env, [await write(c, (w) => retryVoid(w, id))]);
    const sending = await getVoidSending(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    const body: DocumentSendingResponse = { sending };
    return c.json(body, 202);
  })
  .post(
    "/:id/void/close",
    requireRole("owner"),
    validate("param", idParamSchema),
    validate("json", closeVoidRequestSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      await write(c, (w) => closeVoid(w, id, c.req.valid("json")));
      await tryFollow(c.get("db"), c.env, c.get("tenantId"));
      announceSales(c);
      const sending = await getVoidSending(c.get("db"), c.get("tenantId"), c.get("branches"), id);
      const body: DocumentSendingResponse = { sending };
      return c.json(body);
    },
  )
  .get("/:id/deliveries", validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const deliveries = await listDeliveries(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    const body: DeliveriesResponse = { deliveries };
    return c.json(body);
  })
  .post(
    "/:id/deliveries",
    requireRole("sales", "accountant"),
    validate("param", idParamSchema),
    validate("json", addDeliveryRequestSchema),
    async (c) => {
      const delivery = await write(c, (w) => addDelivery(w, c.req.valid("param").id, c.req.valid("json")), {
        requireKey: true,
      });
      const body: DeliveryResponse = { delivery };
      return c.json(body, 201);
    },
  )
  .get("/:id/link", requireRole("sales", "accountant"), validate("param", idParamSchema), async (c) => {
    const link = await findLink(c.get("db"), c.get("tenantId"), c.get("branches"), c.req.valid("param").id);
    // After a change of the key it no longer opens.
    const body: DocumentLinkResponse = {
      link: link && (await isOurToken(c.env, LINK_TOKEN, link.token)) ? link : null,
    };
    return c.json(body);
  })
  .post("/:id/link", requireRole("sales", "accountant"), validate("param", idParamSchema), async (c) => {
    const token = await newToken(c.env, LINK_TOKEN);
    const isOurs = (old: string) => isOurToken(c.env, LINK_TOKEN, old);
    const link = await write(c, (w) => createLink(w, c.req.valid("param").id, token, isOurs));
    const body: DocumentLinkResponse = { link };
    return c.json(body, 201);
  })
  .delete("/:id/link", requireRole("sales", "accountant"), validate("param", idParamSchema), async (c) => {
    await write(c, (w) => turnOffLink(w, c.req.valid("param").id));
    const body: DocumentLinkResponse = { link: null };
    return c.json(body);
  })
  .get("/:id/sending", requireRole("sales", "accountant"), validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const sending = await getDocumentSending(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    const body: DocumentSendingResponse = { sending };
    return c.json(body);
  })
  .get("/:id/sending/xml", requireRole("sales", "accountant"), validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const { fileName, data } = await getSentFile(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    return c.body(data, 200, download("application/xml", fileName));
  })
  .get("/:id/sending/cdr", requireRole("sales", "accountant"), validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const { fileName, data } = await getReceipt(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    return c.body(data, 200, download("application/zip", fileName));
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
      await tryFollow(c.get("db"), c.env, c.get("tenantId"));
      announceSales(c);
      const sending = await getDocumentSending(c.get("db"), c.get("tenantId"), c.get("branches"), id);
      const body: DocumentSendingResponse = { sending };
      return c.json(body);
    },
  );
