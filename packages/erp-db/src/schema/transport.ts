import { sql } from "drizzle-orm";
import { check, pgTable, text, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { id, softDelete, timestamps } from "./columns";
import { tenantId } from "./tenant";

// Only to fill in a despatch guide faster: the guide keeps its own copy and does not point to them.

/** A company that takes the goods. */
export const carrier = pgTable(
  "carrier",
  {
    id: id(),
    tenantId: tenantId(),
    ruc: text("ruc").notNull(),
    name: text("name").notNull(),
    /** Its registration at the Ministry of Transport. */
    mtcNumber: text("mtc_number"),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("carrier_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("carrier_ruc_idx").on(t.tenantId, t.ruc).where(sql`${t.deletedAt} is null`),
  ],
);

export const driver = pgTable(
  "driver",
  {
    id: id(),
    tenantId: tenantId(),
    idType: text("id_type", { enum: ["dni", "ce", "passport"] }).notNull(),
    idNumber: text("id_number").notNull(),
    firstNames: text("first_names").notNull(),
    lastNames: text("last_names").notNull(),
    licence: text("licence").notNull(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("driver_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("driver_id_number_idx").on(t.tenantId, t.idType, t.idNumber).where(sql`${t.deletedAt} is null`),
    check("driver_id_type_check", sql`${t.idType} in ('dni', 'ce', 'passport')`),
  ],
);

/** A vehicle of the company. */
export const vehicle = pgTable(
  "vehicle",
  {
    id: id(),
    tenantId: tenantId(),
    plate: text("plate").notNull(),
    /** To tell it from the others: "Camión blanco". */
    description: text("description"),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("vehicle_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("vehicle_plate_idx").on(t.tenantId, t.plate).where(sql`${t.deletedAt} is null`),
  ],
);
