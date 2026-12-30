import { schema } from "@ticketya/erp-db";
import { isValidRuc } from "@ticketya/shared";
import { eq } from "drizzle-orm";
import { fail } from "../lib/errors";
import type { Write } from "../lib/write";
import { catalogOf } from "./product-catalogs";

const { carrier, company, driver, vehicle } = schema;
/** A guide has its own copy, so they can always be deleted. */
const neverUsed = { inUse: "", isUsed: async () => false };

const carrierCatalog = catalogOf({
  table: carrier,
  sortBy: [carrier.name],
  entity: "carrier",
  notFound: "Transportista no encontrado.",
  duplicate: { carrier_ruc_idx: "Ya tienes un transportista con ese RUC." },
  ...neverUsed,
});

/** Now, and not when the guide is issued. */
async function assertRuc({ tx, tenantId }: Write, ruc: string | undefined) {
  if (ruc === undefined) return;
  if (!isValidRuc(ruc)) fail(409, "El RUC del transportista no existe. Revísalo.");
  const [own] = await tx.select({ ruc: company.ruc }).from(company).where(eq(company.tenantId, tenantId));
  if (own?.ruc === ruc) fail(409, "El transportista no puede ser tu propia empresa. Elige transporte privado.");
}

export const carriers: typeof carrierCatalog = {
  ...carrierCatalog,
  async create(w, values) {
    await assertRuc(w, values.ruc);
    return carrierCatalog.create(w, values);
  },
  async update(w, id, values) {
    await assertRuc(w, values.ruc);
    return carrierCatalog.update(w, id, values);
  },
};

export const drivers = catalogOf({
  table: driver,
  sortBy: [driver.lastNames, driver.firstNames],
  entity: "driver",
  notFound: "Chofer no encontrado.",
  duplicate: { driver_id_number_idx: "Ya tienes un chofer con ese documento." },
  ...neverUsed,
});

export const vehicles = catalogOf({
  table: vehicle,
  sortBy: [vehicle.plate],
  entity: "vehicle",
  notFound: "Vehículo no encontrado.",
  duplicate: { vehicle_plate_idx: "Ya tienes un vehículo con esa placa." },
  ...neverUsed,
});
