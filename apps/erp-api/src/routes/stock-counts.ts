import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import { idParamSchema } from "../schemas/fields";
import {
  type CountLinesResponse,
  type CountResponse,
  type CountsResponse,
  cancelCountRequestSchema,
  countLinesQuerySchema,
  countListQuerySchema,
  type ImportCountResponse,
  importCountRequestSchema,
  type SavedCountLinesResponse,
  saveCountLinesRequestSchema,
  startCountRequestSchema,
} from "../schemas/stock-counts";
import { importCount, RowProblems } from "../services/stock-count-import";
import {
  applyCount,
  cancelCount,
  getCount,
  listCountLines,
  listCounts,
  saveCountLines,
  startCount,
} from "../services/stock-counts";
import type { AppEnv } from "../types";

const idParam = validate("param", idParamSchema);
const canWrite = requireRole("warehouse");

/** Nobody stops selling: see "Counts" in the README. */
export const stockCountRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .get("/", validate("query", countListQuerySchema), async (c) => {
    const query = c.req.valid("query");
    const body: CountsResponse = await listCounts(c.get("db"), c.get("tenantId"), c.get("branches"), query);
    return c.json(body);
  })
  .get("/:id", idParam, async (c) => {
    const { id } = c.req.valid("param");
    const body: CountResponse = { count: await getCount(c.get("db"), c.get("tenantId"), c.get("branches"), id) };
    return c.json(body);
  })
  .get("/:id/lines", idParam, validate("query", countLinesQuerySchema), async (c) => {
    const body: CountLinesResponse = await listCountLines(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("param").id,
      c.req.valid("query"),
    );
    return c.json(body);
  })
  .post("/", canWrite, validate("json", startCountRequestSchema), async (c) => {
    const run = async (w: Parameters<typeof startCount>[0]) => ({ count: await startCount(w, c.req.valid("json")) });
    return c.json(await write<CountResponse>(c, run, { requireKey: true }), 201);
  })
  .put("/:id/lines", canWrite, idParam, validate("json", saveCountLinesRequestSchema), async (c) => {
    const run = async (w: Parameters<typeof saveCountLines>[0]) => ({
      lines: await saveCountLines(w, c.req.valid("param").id, c.req.valid("json")),
    });
    // Repeated later, what was counted would be compared with another moment.
    return c.json(await write<SavedCountLinesResponse>(c, run, { requireKey: true }));
  })
  .post("/:id/import", canWrite, idParam, validate("json", importCountRequestSchema), async (c) => {
    const body = await write<ImportCountResponse>(
      c,
      (w) => importCount(w, c.req.valid("param").id, c.req.valid("json")),
      { requireKey: true },
    ).catch((error) => {
      if (error instanceof RowProblems) return { saved: 0, problems: error.problems };
      throw error;
    });
    return c.json(body);
  })
  .post("/:id/apply", canWrite, idParam, async (c) => {
    const body = await write<CountResponse>(c, async (w) => ({ count: await applyCount(w, c.req.valid("param").id) }));
    return c.json(body);
  })
  .post("/:id/cancel", canWrite, idParam, validate("json", cancelCountRequestSchema), async (c) => {
    const body = await write<CountResponse>(c, async (w) => ({
      count: await cancelCount(w, c.req.valid("param").id, c.req.valid("json")),
    }));
    return c.json(body);
  });
