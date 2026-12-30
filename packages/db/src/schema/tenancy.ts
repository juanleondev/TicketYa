import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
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
  /** When the ERP was enabled for this business; null means it does not have it. Set by hand, see the README. */
  erpEnabledAt: integer("erp_enabled_at", { mode: "timestamp_ms" }),
  ...timestamps,
});

export const store = sqliteTable(
  "store",
  {
    id: id(),
    tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Printed on the tickets of its registers; null prints the business address. */
    address: text("address"),
    /** Printed like `address`; null prints the business phone. */
    phone: text("phone"),
    ...timestamps,
    /** Set while the store is deactivated; stores are never deleted, and clearing it reactivates them. */
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  // Two active stores with the same name could not be told apart in the panel.
  (t) => [
    uniqueIndex("store_active_name_idx").on(t.tenantId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
  ],
);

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
    /** Last sync of the current device, a few minutes behind at most. Null: none yet, or from before it was saved. */
    lastSyncAt: integer("last_sync_at", { mode: "timestamp_ms" }),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    /** Initial choice of the seller in a business with the ERP. Null: only the sale note. */
    defaultDocument: text("default_document", { enum: ["boleta", "factura"] }),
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

/**
 * Phone linked to a register so the seller can take payment voucher photos with
 * it. The register shows a one-time pairing code (as a QR); the phone claims it
 * and gets its own token. A register has at most one live link.
 */
export const companionLink = sqliteTable(
  "companion_link",
  {
    id: id(),
    tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
    registerId: text("register_id")
      .notNull()
      .references(() => register.id),
    /** SHA-256 hex of the pairing code; cleared once claimed. */
    pairCodeHash: text("pair_code_hash"),
    pairCodeExpiresAt: integer("pair_code_expires_at", { mode: "timestamp_ms" }).notNull(),
    /** SHA-256 hex of the phone token, set when the code is claimed. */
    tokenHash: text("token_hash"),
    claimedAt: integer("claimed_at", { mode: "timestamp_ms" }),
    /** When the phone token stops working. */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("companion_link_pair_code_idx").on(t.pairCodeHash),
    // `requireCompanion` looks links up by the SHA-256 of the bearer token.
    uniqueIndex("companion_link_token_idx").on(t.tokenHash),
    index("companion_link_register_idx").on(t.tenantId, t.registerId),
  ],
);

/**
 * Sign-in to the ERP. It starts with a one-time code that goes through the browser, which the ERP
 * exchanges for a session token. The token works while the TicketYa session it came from does.
 */
export const erpSession = sqliteTable(
  "erp_session",
  {
    id: id(),
    tenantId: tenantId().references(() => organization.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    /** Better Auth session. No foreign key: Better Auth deletes the row on sign-out, which ends this one too. */
    sessionId: text("session_id").notNull(),
    /** SHA-256 hex of the one-time code. */
    codeHash: text("code_hash").notNull(),
    codeExpiresAt: integer("code_expires_at", { mode: "timestamp_ms" }).notNull(),
    /** SHA-256 hex of the session token, set when the code is redeemed. */
    tokenHash: text("token_hash"),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("erp_session_code_idx").on(t.codeHash),
    // The ERP looks the token up on every request.
    uniqueIndex("erp_session_token_idx").on(t.tokenHash),
  ],
);
