import { Hono } from "hono";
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
import { issueCreditNote } from "../services/credit-notes";
import { getSalesDocument, issueSalesDocument, listSalesDocuments } from "../services/sales-documents";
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
      return c.json(body, 201);
    },
  );
