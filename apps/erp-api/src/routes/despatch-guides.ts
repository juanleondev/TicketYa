import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import {
  type DespatchGuideResponse,
  type DespatchGuidesResponse,
  despatchGuideListQuerySchema,
  type IssueDespatchGuideResponse,
  issueDespatchGuideRequestSchema,
  searchDespatchGuidesRequestSchema,
} from "../schemas/despatch-guides";
import { idParamSchema } from "../schemas/fields";
import { getDespatchGuide, issueDespatchGuide, listDespatchGuides } from "../services/despatch-guides";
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
    return c.json(body, 201);
  });
