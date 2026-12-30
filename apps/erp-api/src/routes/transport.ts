import type { OkResponse } from "@ticketya/shared";
import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import { idParamSchema } from "../schemas/fields";
import {
  type CarrierResponse,
  type CarriersResponse,
  createCarrierRequestSchema,
  createDriverRequestSchema,
  createVehicleRequestSchema,
  type DriverResponse,
  type DriversResponse,
  updateCarrierRequestSchema,
  updateDriverRequestSchema,
  updateVehicleRequestSchema,
  type VehicleResponse,
  type VehiclesResponse,
} from "../schemas/transport";
import { carriers, drivers, vehicles } from "../services/transport";
import type { AppEnv } from "../types";

const idParam = validate("param", idParamSchema);
/** Those who issue guides. Nobody else needs to see the drivers' documents. */
const issuesGuides = requireRole("sales", "warehouse");
const OK: OkResponse = { ok: true };

const toCarrier = ({ id, ruc, name, mtcNumber }: CarrierResponse["carrier"]) => ({ id, ruc, name, mtcNumber });
const toDriver = ({ id, idType, idNumber, firstNames, lastNames, licence }: DriverResponse["driver"]) => ({
  id,
  idType,
  idNumber,
  firstNames,
  lastNames,
  licence,
});
const toVehicle = ({ id, plate, description }: VehicleResponse["vehicle"]) => ({ id, plate, description });

export const carrierRoutes = new Hono<AppEnv>()
  .use(issuesGuides)
  .get("/", async (c) => {
    const rows = await carriers.list(c.get("db"), c.get("tenantId"));
    const body: CarriersResponse = { carriers: rows.map(toCarrier) };
    return c.json(body);
  })
  .post("/", validate("json", createCarrierRequestSchema), async (c) => {
    const body = await write<CarrierResponse>(c, async (w) => ({
      carrier: toCarrier(await carriers.create(w, c.req.valid("json"))),
    }));
    return c.json(body, 201);
  })
  .patch("/:id", idParam, validate("json", updateCarrierRequestSchema), async (c) => {
    const body = await write<CarrierResponse>(c, async (w) => ({
      carrier: toCarrier(await carriers.update(w, c.req.valid("param").id, c.req.valid("json"))),
    }));
    return c.json(body);
  })
  .delete("/:id", idParam, async (c) => {
    return c.json(await write(c, (w) => carriers.remove(w, c.req.valid("param").id).then(() => OK)));
  });

export const driverRoutes = new Hono<AppEnv>()
  .use(issuesGuides)
  .get("/", async (c) => {
    const rows = await drivers.list(c.get("db"), c.get("tenantId"));
    const body: DriversResponse = { drivers: rows.map(toDriver) };
    return c.json(body);
  })
  .post("/", validate("json", createDriverRequestSchema), async (c) => {
    const body = await write<DriverResponse>(c, async (w) => ({
      driver: toDriver(await drivers.create(w, c.req.valid("json"))),
    }));
    return c.json(body, 201);
  })
  .patch("/:id", idParam, validate("json", updateDriverRequestSchema), async (c) => {
    const body = await write<DriverResponse>(c, async (w) => ({
      driver: toDriver(await drivers.update(w, c.req.valid("param").id, c.req.valid("json"))),
    }));
    return c.json(body);
  })
  .delete("/:id", idParam, async (c) => {
    return c.json(await write(c, (w) => drivers.remove(w, c.req.valid("param").id).then(() => OK)));
  });

export const vehicleRoutes = new Hono<AppEnv>()
  .use(issuesGuides)
  .get("/", async (c) => {
    const rows = await vehicles.list(c.get("db"), c.get("tenantId"));
    const body: VehiclesResponse = { vehicles: rows.map(toVehicle) };
    return c.json(body);
  })
  .post("/", validate("json", createVehicleRequestSchema), async (c) => {
    const body = await write<VehicleResponse>(c, async (w) => ({
      vehicle: toVehicle(await vehicles.create(w, c.req.valid("json"))),
    }));
    return c.json(body, 201);
  })
  .patch("/:id", idParam, validate("json", updateVehicleRequestSchema), async (c) => {
    const body = await write<VehicleResponse>(c, async (w) => ({
      vehicle: toVehicle(await vehicles.update(w, c.req.valid("param").id, c.req.valid("json"))),
    }));
    return c.json(body);
  })
  .delete("/:id", idParam, async (c) => {
    return c.json(await write(c, (w) => vehicles.remove(w, c.req.valid("param").id).then(() => OK)));
  });
