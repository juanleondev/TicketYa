import { Hono } from "hono";
import { download } from "../lib/download";
import { trySendSoon } from "../lib/send-queue";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import {
  closeGuideRequestSchema,
  type DespatchGuideResponse,
  type DespatchGuidesResponse,
  despatchGuideListQuerySchema,
  type IssueDespatchGuideResponse,
  issueDespatchGuideRequestSchema,
  searchDespatchGuidesRequestSchema,
} from "../schemas/despatch-guides";
import { idParamSchema } from "../schemas/fields";
import type { DocumentSendingResponse } from "../schemas/sunat-sending";
import { closeGuide } from "../services/close-guide";
import { getDespatchGuide, issueDespatchGuide, listDespatchGuides } from "../services/despatch-guides";
import { getGuideReceipt, getGuideSending, getSentGuide, retryGuide } from "../services/sunat-sending";
import type { AppEnv } from "../types";

export const despatchGuideRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .get("/", validate("query", despatchGuideListQuerySchema), async (c) => {
    const body: DespatchGuidesResponse = await listDespatchGuides(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("query"),
    );
    return c.json(body);
  })
  .post("/search", validate("json", searchDespatchGuidesRequestSchema), async (c) => {
    const body: DespatchGuidesResponse = await listDespatchGuides(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("json"),
    );
    return c.json(body);
  })
  .get("/:id", validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const body: DespatchGuideResponse = {
      guide: await getDespatchGuide(c.get("db"), c.get("tenantId"), c.get("branches"), id),
    };
    return c.json(body);
  })
  .post("/", requireRole("sales", "warehouse"), validate("json", issueDespatchGuideRequestSchema), async (c) => {
    const { roles } = c.get("session");
    const body: IssueDespatchGuideResponse = await write(c, (w) => issueDespatchGuide(w, roles, c.req.valid("json")), {
      requireKey: true,
    });
    await trySendSoon(c.env, [{ tenantId: c.get("tenantId"), guideId: body.guide.id }]);
    return c.json(body, 201);
  })
  .post(
    "/:id/close",
    requireRole("owner"),
    validate("param", idParamSchema),
    validate("json", closeGuideRequestSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      await write(c, (w) => closeGuide(w, id, c.req.valid("json")));
      const body: DespatchGuideResponse = {
        guide: await getDespatchGuide(c.get("db"), c.get("tenantId"), c.get("branches"), id),
      };
      return c.json(body);
    },
  )
  // Whoever hands over the goods has to know if they may leave.
  .get("/:id/sending", validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const sending = await getGuideSending(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    const body: DocumentSendingResponse = { sending };
    return c.json(body);
  })
  .get("/:id/sending/xml", validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const { fileName, data } = await getSentGuide(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    return c.body(data, 200, download("application/xml", fileName));
  })
  .get("/:id/sending/cdr", validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const { fileName, data } = await getGuideReceipt(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    return c.body(data, 200, download("application/zip", fileName));
  })
  .post("/:id/sending/retry", requireRole("sales", "warehouse"), validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    await trySendSoon(c.env, [await write(c, (w) => retryGuide(w, id))]);
    const sending = await getGuideSending(c.get("db"), c.get("tenantId"), c.get("branches"), id);
    const body: DocumentSendingResponse = { sending };
    return c.json(body, 202);
  });
