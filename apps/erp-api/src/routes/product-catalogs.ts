import type { OkResponse } from "@ticketya/shared";
import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import { idParamSchema } from "../schemas/fields";
import {
  type BrandResponse,
  type BrandsResponse,
  catalogNameRequestSchema,
  createGroupRequestSchema,
  createUnitRequestSchema,
  type FamiliesResponse,
  type FamilyResponse,
  type GroupResponse,
  type GroupsResponse,
  groupListQuerySchema,
  type UnitResponse,
  type UnitsResponse,
  updateGroupRequestSchema,
  updateUnitRequestSchema,
} from "../schemas/product-catalogs";
import { brands, createGroup, families, groups, listGroups, units } from "../services/product-catalogs";
import type { AppEnv } from "../types";

const idParam = validate("param", idParamSchema);
/** Whoever looks after the products looks after these lists too. Everyone reads them. */
const canWrite = requireRole("warehouse", "accountant");
const OK: OkResponse = { ok: true };

const toFamily = ({ id, name }: FamilyResponse["family"]) => ({ id, name });
const toGroup = ({ id, familyId, name }: GroupResponse["group"]) => ({ id, familyId, name });
const toBrand = ({ id, name }: BrandResponse["brand"]) => ({ id, name });
const toUnit = ({ id, name, sunatCode }: UnitResponse["unit"]) => ({ id, name, sunatCode });

export const productFamilyRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const rows = await families.list(c.get("db"), c.get("tenantId"));
    const body: FamiliesResponse = { families: rows.map(toFamily) };
    return c.json(body);
  })
  .post("/", canWrite, validate("json", catalogNameRequestSchema), async (c) => {
    const body = await write<FamilyResponse>(c, async (w) => ({
      family: toFamily(await families.create(w, c.req.valid("json"))),
    }));
    return c.json(body, 201);
  })
  .patch("/:id", canWrite, idParam, validate("json", catalogNameRequestSchema), async (c) => {
    const body = await write<FamilyResponse>(c, async (w) => ({
      family: toFamily(await families.update(w, c.req.valid("param").id, c.req.valid("json"))),
    }));
    return c.json(body);
  })
  .delete("/:id", canWrite, idParam, async (c) => {
    return c.json(await write(c, (w) => families.remove(w, c.req.valid("param").id).then(() => OK)));
  });

export const productGroupRoutes = new Hono<AppEnv>()
  .get("/", validate("query", groupListQuerySchema), async (c) => {
    const rows = await listGroups(c.get("db"), c.get("tenantId"), c.req.valid("query").familyId);
    const body: GroupsResponse = { groups: rows.map(toGroup) };
    return c.json(body);
  })
  .post("/", canWrite, validate("json", createGroupRequestSchema), async (c) => {
    const body = await write<GroupResponse>(c, async (w) => ({
      group: toGroup(await createGroup(w, c.req.valid("json"))),
    }));
    return c.json(body, 201);
  })
  .patch("/:id", canWrite, idParam, validate("json", updateGroupRequestSchema), async (c) => {
    const body = await write<GroupResponse>(c, async (w) => ({
      group: toGroup(await groups.update(w, c.req.valid("param").id, c.req.valid("json"))),
    }));
    return c.json(body);
  })
  .delete("/:id", canWrite, idParam, async (c) => {
    return c.json(await write(c, (w) => groups.remove(w, c.req.valid("param").id).then(() => OK)));
  });

export const brandRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const rows = await brands.list(c.get("db"), c.get("tenantId"));
    const body: BrandsResponse = { brands: rows.map(toBrand) };
    return c.json(body);
  })
  .post("/", canWrite, validate("json", catalogNameRequestSchema), async (c) => {
    const body = await write<BrandResponse>(c, async (w) => ({
      brand: toBrand(await brands.create(w, c.req.valid("json"))),
    }));
    return c.json(body, 201);
  })
  .patch("/:id", canWrite, idParam, validate("json", catalogNameRequestSchema), async (c) => {
    const body = await write<BrandResponse>(c, async (w) => ({
      brand: toBrand(await brands.update(w, c.req.valid("param").id, c.req.valid("json"))),
    }));
    return c.json(body);
  })
  .delete("/:id", canWrite, idParam, async (c) => {
    return c.json(await write(c, (w) => brands.remove(w, c.req.valid("param").id).then(() => OK)));
  });

export const unitRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const rows = await units.list(c.get("db"), c.get("tenantId"));
    const body: UnitsResponse = { units: rows.map(toUnit) };
    return c.json(body);
  })
  .post("/", canWrite, validate("json", createUnitRequestSchema), async (c) => {
    const body = await write<UnitResponse>(c, async (w) => ({
      unit: toUnit(await units.create(w, c.req.valid("json"))),
    }));
    return c.json(body, 201);
  })
  .patch("/:id", canWrite, idParam, validate("json", updateUnitRequestSchema), async (c) => {
    const body = await write<UnitResponse>(c, async (w) => ({
      unit: toUnit(await units.update(w, c.req.valid("param").id, c.req.valid("json"))),
    }));
    return c.json(body);
  })
  .delete("/:id", canWrite, idParam, async (c) => {
    return c.json(await write(c, (w) => units.remove(w, c.req.valid("param").id).then(() => OK)));
  });
