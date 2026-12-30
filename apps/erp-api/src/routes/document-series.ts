import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import {
  createSeriesRequestSchema,
  type SeriesListResponse,
  type SeriesResponse,
  updateSeriesRequestSchema,
} from "../schemas/document-series";
import { branchListQuerySchema, idParamSchema } from "../schemas/fields";
import { createSeries, deleteSeries, listSeries, updateSeries } from "../services/document-series";
import type { AppEnv } from "../types";

export const documentSeriesRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .get("/", validate("query", branchListQuerySchema), async (c) => {
    const body: SeriesListResponse = {
      series: await listSeries(c.get("db"), c.get("tenantId"), c.get("branches"), c.req.valid("query")),
    };
    return c.json(body);
  })
  .post("/", requireRole("owner"), validate("json", createSeriesRequestSchema), async (c) => {
    const body = await write<SeriesResponse>(c, async (w) => ({ series: await createSeries(w, c.req.valid("json")) }));
    return c.json(body, 201);
  })
  .patch(
    "/:id",
    requireRole("owner"),
    validate("param", idParamSchema),
    validate("json", updateSeriesRequestSchema),
    async (c) => {
      const body = await write<SeriesResponse>(c, async (w) => ({
        series: await updateSeries(w, c.req.valid("param").id, c.req.valid("json")),
      }));
      return c.json(body);
    },
  )
  .delete("/:id", requireRole("owner"), validate("param", idParamSchema), async (c) => {
    const body = await write<SeriesResponse>(c, async (w) => ({
      series: await deleteSeries(w, c.req.valid("param").id),
    }));
    return c.json(body);
  });
