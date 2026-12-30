import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import {
  type CompanyResponse,
  createCompanyRequestSchema,
  logoRequestSchema,
  updateCompanyRequestSchema,
} from "../schemas/company";
import { createCompany, deleteLogo, getCompany, getLogo, replaceLogo, updateCompany } from "../services/company";
import type { AppEnv } from "../types";

export const companyRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const body: CompanyResponse = { company: await getCompany(c.get("db"), c.get("tenantId")) };
    return c.json(body);
  })
  .post("/", requireRole("owner"), validate("json", createCompanyRequestSchema), async (c) => {
    const body = await write<CompanyResponse>(c, async (w) => ({
      company: await createCompany(w, c.req.valid("json")),
    }));
    return c.json(body, 201);
  })
  .patch("/", requireRole("owner"), validate("json", updateCompanyRequestSchema), async (c) => {
    const body = await write<CompanyResponse>(c, async (w) => ({
      company: await updateCompany(w, c.req.valid("json")),
    }));
    return c.json(body);
  })
  .get("/logo", async (c) => {
    const logo = await getLogo(c.get("db"), c.get("tenantId"));
    return c.body(new Uint8Array(logo.data), 200, {
      "Content-Type": logo.contentType,
      "Cache-Control": "private, no-cache",
      "X-Content-Type-Options": "nosniff",
    });
  })
  .put("/logo", requireRole("owner"), validate("json", logoRequestSchema), async (c) => {
    const body = await write<CompanyResponse>(c, async (w) => ({ company: await replaceLogo(w, c.req.valid("json")) }));
    return c.json(body);
  })
  .delete("/logo", requireRole("owner"), async (c) => {
    const body = await write<CompanyResponse>(c, async (w) => ({ company: await deleteLogo(w) }));
    return c.json(body);
  });
