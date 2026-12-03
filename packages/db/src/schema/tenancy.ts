import { integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { organization, user } from "./auth";
import { id, tenantId, timestamps } from "./columns";

export const tenantSettings = sqliteTable("tenant_settings", {
  tenantId: text("tenant_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  businessName: text("business_name").notNull(),
  ruc: text("ruc"),
  address: text("address"),
  phone: text("phone"),
  email: text("email"),
  /** R2 object key of the logo printed on tickets. */
  logoKey: text("logo_key"),
  ticketFooter: text("ticket_footer"),
  ticketWidth: text("ticket_width", { enum: ["58", "80"] })
    .notNull()
    .default("80"),
  pricesIncludeIgv: integer("prices_include_igv", { mode: "boolean" }).notNull().default(true),
  ...timestamps,
});

export const store = sqliteTable("store", {
  id: id(),
  tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  address: text("address"),
  ...timestamps,
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
});

/** A registered device that issues sale notes with its own series. */
export const register = sqliteTable(
  "register",
  {
    id: id(),
    tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id),
    name: text("name").notNull(),
    series: text("series").notNull(),
    /** Last number confirmed by the server; devices keep their own counter offline. */
    lastNumber: integer("last_number").notNull().default(0),
    deviceTokenHash: text("device_token_hash"),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("register_tenant_series_idx").on(t.tenantId, t.series),
    // `requireDevice` looks registers up by the SHA-256 of the bearer token.
    uniqueIndex("register_device_token_idx").on(t.deviceTokenHash),
  ],
);

export const cashierPin = sqliteTable(
  "cashier_pin",
  {
    tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    pinHash: text("pin_hash").notNull(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.userId] })],
);
