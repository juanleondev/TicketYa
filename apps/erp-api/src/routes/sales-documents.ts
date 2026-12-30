import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import { issueSalesDocumentRequestSchema } from "../schemas/sales-documents";
import { issueSalesDocument } from "../services/sales-documents";
import type { AppEnv } from "../types";

export const salesDocumentRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .post("/", requireRole("sales"), validate("json", issueSalesDocumentRequestSchema), async (c) => {
    const body = await write(c, (w) => issueSalesDocument(w, c.req.valid("json")), { requireKey: true });
    return c.json(body, 201);
  });
