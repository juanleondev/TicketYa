import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import { type CompanyResponse, createCompanyRequestSchema, updateCompanyRequestSchema } from "../schemas/company";
import { createCompany, getCompany, updateCompany } from "../services/company";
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
  });
