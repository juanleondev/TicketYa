import { schema } from "@ticketya/erp-db";
import { isValidRuc } from "@ticketya/shared";
import { fail } from "../lib/errors";
import { catalogOf } from "./product-catalogs";

const { carrier, driver, vehicle } = schema;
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
function assertRuc(ruc: string | undefined) {
  if (ruc !== undefined && !isValidRuc(ruc)) fail(409, "El RUC del transportista no existe. Revísalo.");
}

export const carriers: typeof carrierCatalog = {
  ...carrierCatalog,
  async create(w, values) {
    assertRuc(values.ruc);
    return carrierCatalog.create(w, values);
  },
  async update(w, id, values) {
    assertRuc(values.ruc);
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
