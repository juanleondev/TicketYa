import type {
  ActivateRegisterResponse,
  RegisterResponse,
  RegistersResponse,
  StoreResponse,
  StoresResponse,
} from "@ticketya/shared";
import {
  createRegisterRequestSchema,
  createStoreRequestSchema,
  updateRegisterRequestSchema,
  updateStoreRequestSchema,
} from "@ticketya/shared";
import { Hono } from "hono";
import { validate } from "../../lib/validator";
import {
  activateRegister,
  createRegister,
  listRegisters,
  setRegisterActive,
  setRegisterDefaultDocument,
} from "../../services/registers";
import { createStore, listStores, updateStore } from "../../services/stores";
import type { AppEnv } from "../../types";

/** Stores (branches). They are deactivated, never deleted: their notes keep pointing to them. */
export const storeRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const body: StoresResponse = { stores: await listStores(c.get("db"), c.get("tenantId")) };
    return c.json(body);
  })
  .post("/", validate("json", createStoreRequestSchema), async (c) => {
    const body: StoreResponse = {
      store: await createStore(c.get("db"), c.get("tenantId"), c.get("userId"), c.req.valid("json")),
    };
    return c.json(body, 201);
  })
  .patch("/:id", validate("json", updateStoreRequestSchema), async (c) => {
    const body: StoreResponse = {
      store: await updateStore(c.get("db"), c.get("tenantId"), c.get("userId"), c.req.param("id"), c.req.valid("json")),
    };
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
  .patch("/:id", validate("json", updateRegisterRequestSchema), async (c) => {
    const change = c.req.valid("json");
    const target = [c.get("db"), c.get("tenantId"), c.get("userId"), c.req.param("id")] as const;
    const register =
      "active" in change
        ? await setRegisterActive(...target, change.active)
        : await setRegisterDefaultDocument(...target, change.defaultDocument);
    const body: RegisterResponse = { register };
    return c.json(body);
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
