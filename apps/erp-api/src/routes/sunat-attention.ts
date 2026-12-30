import { Hono } from "hono";
import { validate } from "../lib/validator";
import { requireBranch } from "../middleware/branch";
import { type SunatAttentionResponse, sunatAttentionQuerySchema } from "../schemas/sunat-attention";
import { listSunatAttention } from "../services/sunat-attention";
import type { AppEnv } from "../types";

/** For everyone: whoever sees it first can say so. */
export const sunatAttentionRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .get("/", validate("query", sunatAttentionQuerySchema), async (c) => {
    const body: SunatAttentionResponse = await listSunatAttention(
      c.get("db"),
      c.env,
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("query"),
    );
    return c.json(body);
  });
