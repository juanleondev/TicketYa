import type { OkResponse } from "@ticketya/shared";
import { Hono } from "hono";
import { z } from "zod";
import { createDocumentLookup } from "../lib/document-lookup";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import {
  createPartyRequestSchema,
  type LookupPartyResponse,
  lookupPartyRequestSchema,
  type PartyAddressResponse,
  type PartyResponse,
  partyAddressRequestSchema,
  type SearchPartiesResponse,
  searchPartiesRequestSchema,
  updatePartyAddressRequestSchema,
  updatePartyRequestSchema,
} from "../schemas/parties";
import {
  createAddress,
  createParty,
  deleteAddress,
  deleteParty,
  getParty,
  lookupParty,
  searchParties,
  updateAddress,
  updateParty,
} from "../services/parties";
import type { AppEnv } from "../types";

// Lower case, as Postgres writes them: the audit log compares ids as text.
const uuid = z.uuid().toLowerCase();
const idParam = validate("param", z.object({ id: uuid }));
const addressParams = validate("param", z.object({ id: uuid, addressId: uuid }));
const OK: OkResponse = { ok: true };

/** Customers and suppliers. Every role registers them; credit and deletion are for a few. */
export const partyRoutes = new Hono<AppEnv>()
  .post("/search", validate("json", searchPartiesRequestSchema), async (c) => {
    const body: SearchPartiesResponse = await searchParties(c.get("db"), c.get("tenantId"), c.req.valid("json"));
    return c.json(body);
  })
  .post("/lookup", validate("json", lookupPartyRequestSchema), async (c) => {
    const lookup = createDocumentLookup(c.env);
    const body: LookupPartyResponse = await lookupParty(c.get("db"), c.get("tenantId"), c.req.valid("json"), lookup);
    return c.json(body);
  })
  .get("/:id", idParam, async (c) => {
    const body: PartyResponse = { party: await getParty(c.get("db"), c.get("tenantId"), c.req.valid("param").id) };
    return c.json(body);
  })
  .post("/", validate("json", createPartyRequestSchema), async (c) => {
    const { roles } = c.get("session");
    const body = await write<PartyResponse>(c, async (w) => ({
      party: await createParty(w, roles, c.req.valid("json")),
    }));
    return c.json(body, 201);
  })
  .patch("/:id", idParam, validate("json", updatePartyRequestSchema), async (c) => {
    const { roles } = c.get("session");
    const body = await write<PartyResponse>(c, async (w) => ({
      party: await updateParty(w, roles, c.req.valid("param").id, c.req.valid("json")),
    }));
    return c.json(body);
  })
  .delete("/:id", requireRole("accountant"), idParam, async (c) => {
    return c.json(await write(c, (w) => deleteParty(w, c.req.valid("param").id).then(() => OK)));
  })
  .post("/:id/addresses", idParam, validate("json", partyAddressRequestSchema), async (c) => {
    const body = await write<PartyAddressResponse>(
      c,
      async (w) => ({ address: await createAddress(w, c.req.valid("param").id, c.req.valid("json")) }),
      { requireKey: true },
    );
    return c.json(body, 201);
  })
  .patch("/:id/addresses/:addressId", addressParams, validate("json", updatePartyAddressRequestSchema), async (c) => {
    const { id, addressId } = c.req.valid("param");
    const body = await write<PartyAddressResponse>(c, async (w) => ({
      address: await updateAddress(w, id, addressId, c.req.valid("json")),
    }));
    return c.json(body);
  })
  .delete("/:id/addresses/:addressId", addressParams, async (c) => {
    const { id, addressId } = c.req.valid("param");
    return c.json(await write(c, (w) => deleteAddress(w, id, addressId).then(() => OK)));
  });
