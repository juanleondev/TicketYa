import { Hono } from "hono";
import { fail } from "../lib/errors";
import { ticketya } from "../lib/ticketya";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import {
  setUserRolesRequestSchema,
  type UserNamesResponse,
  type UserResponse,
  type UsersResponse,
  userParamSchema,
} from "../schemas/users";
import { listUsers, setUserAccess } from "../services/users";
import type { AppEnv } from "../types";

const listPeople = async (env: AppEnv["Bindings"], tenantId: string) =>
  (await ticketya(env).listMembers(tenantId)).filter(({ onlyPin }) => !onlyPin);

/** Who may enter the ERP. The people come from TicketYa; what they can do here is decided here. */
export const userRoutes = new Hono<AppEnv>()
  /** To say who did something, sellers of the registers included. Everyone sees the names, and nothing else. */
  .get("/names", async (c) => {
    const members = await ticketya(c.env).listMembers(c.get("tenantId"));
    const body: UserNamesResponse = { users: members.map(({ id, name }) => ({ id, name })) };
    return c.json(body);
  })
  .use(requireRole("owner"))
  .get("/", async (c) => {
    const tenantId = c.get("tenantId");
    const members = await listPeople(c.env, tenantId);
    const body: UsersResponse = { users: await listUsers(c.get("db"), tenantId, members) };
    return c.json(body);
  })
  .put("/:userId/roles", validate("param", userParamSchema), validate("json", setUserRolesRequestSchema), async (c) => {
    const { userId } = c.req.valid("param");
    const members = await listPeople(c.env, c.get("tenantId"));
    const member = members.find(({ id }) => id === userId) ?? fail(404, "Esta persona no está en tu negocio.");
    const body = await write<UserResponse>(c, async (w) => ({
      user: await setUserAccess(w, member, c.req.valid("json")),
    }));
    return c.json(body);
  });
