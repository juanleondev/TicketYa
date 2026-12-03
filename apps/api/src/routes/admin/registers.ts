import type { ActivateRegisterResponse, RegisterResponse, RegistersResponse, StoresResponse } from "@ticketya/shared";
import { createRegisterRequestSchema } from "@ticketya/shared";
import { Hono } from "hono";
import { validate } from "../../lib/validator";
import { activateRegister, createRegister, listRegisters } from "../../services/registers";
import { listStores } from "../../services/tenant";
import type { AppEnv } from "../../types";

export const storeRoutes = new Hono<AppEnv>().get("/", async (c) => {
  const body: StoresResponse = { stores: await listStores(c.get("db"), c.get("tenantId")) };
  return c.json(body);
});

/** Registers (devices with their own note series) and device activation. */
export const registerRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const body: RegistersResponse = { registers: await listRegisters(c.get("db"), c.get("tenantId")) };
    return c.json(body);
  })
  .post("/", validate("json", createRegisterRequestSchema), async (c) => {
    const body: RegisterResponse = {
      register: await createRegister(c.get("db"), c.get("tenantId"), c.req.valid("json")),
    };
    return c.json(body, 201);
  })
  .post("/:id/activate", async (c) => {
    const body: ActivateRegisterResponse = await activateRegister(
      c.get("db"),
      c.get("tenantId"),
      c.get("userId"),
      c.req.param("id"),
    );
    return c.json(body);
  });
