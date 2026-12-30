import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { amount, id, instant, softDelete, timestamps } from "./columns";
import { tenantId } from "./tenant";

/**
 * A person or company the business sells to, buys from, or both. One row for both roles, so
 * nobody types it twice and its documents, debts and payments point to the same place.
 */
export const party = pgTable(
  "party",
  {
    id: id(),
    tenantId: tenantId(),
    docType: text("doc_type", { enum: ["ruc", "dni", "ce", "passport"] }).notNull(),
    docNumber: text("doc_number").notNull(),
    /** Legal name, as SUNAT has it. */
    name: text("name").notNull(),
    tradeName: text("trade_name"),
    /** Fiscal address. */
    address: text("address"),
    /** Peruvian district code, 6 digits. */
    ubigeo: text("ubigeo"),
    contactName: text("contact_name"),
    contactPhone: text("contact_phone"),
    contactEmail: text("contact_email"),
    /** Status (ACTIVO...) and condition (HABIDO...) of the RUC, and when they were last filled in. */
    taxStatus: text("tax_status"),
    taxCondition: text("tax_condition"),
    taxCheckedAt: instant("tax_checked_at"),

    isCustomer: boolean("is_customer").notNull(),
    /** Who looks after the customer. A name: sellers belong to TicketYa. */
    sellerName: text("seller_name"),
    /** Days the customer has to pay. 0: only cash. */
    paymentTermDays: integer("payment_term_days").notNull().default(0),
    /** Most the customer may owe, in soles. 0: no credit. */
    creditLimit: amount("credit_limit").notNull().default("0.00"),

    isSupplier: boolean("is_supplier").notNull(),
    /** Currency the supplier usually invoices in. */
    supplierCurrency: text("supplier_currency", { enum: ["PEN", "USD"] })
      .notNull()
      .default("PEN"),

    /** Names and document without accents or punctuation, in lower case. Written by the API. */
    searchText: text("search_text").notNull(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("party_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("party_document_idx").on(t.tenantId, t.docType, t.docNumber).where(sql`${t.deletedAt} is null`),
    // Spanish order: by default Postgres sorts by bytes, with "Á" and "a" after "Z".
    index("party_name_idx").on(t.tenantId, sql`${t.name} collate "es-x-icu"`, t.id),
    check(
      "party_document_check",
      sql`case ${t.docType} when 'ruc' then ${t.docNumber} ~ '^[0-9]{11}$' when 'dni' then ${t.docNumber} ~ '^[0-9]{8}$'
        else ${t.docType} in ('ce', 'passport') and ${t.docNumber} ~ '^[A-Z0-9]{4,12}$' end`,
    ),
    check("party_role_check", sql`${t.isCustomer} or ${t.isSupplier}`),
    check("party_ubigeo_check", sql`${t.ubigeo} ~ '^[0-9]{6}$'`),
    check("party_credit_check", sql`${t.paymentTermDays} >= 0 and ${t.creditLimit} >= 0`),
    check("party_currency_check", sql`${t.supplierCurrency} in ('PEN', 'USD')`),
  ],
);

/** Places where a customer receives goods, besides the fiscal address. */
export const partyAddress = pgTable(
  "party_address",
  {
    id: id(),
    tenantId: tenantId(),
    partyId: uuid("party_id").notNull(),
    /** How people call it: "Obra Surco". */
    label: text("label"),
    address: text("address").notNull(),
    ubigeo: text("ubigeo"),
    /** Directions for the driver. */
    reference: text("reference"),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("party_address_tenant_id_key").on(t.tenantId, t.id),
    foreignKey({
      name: "party_address_party_fk",
      columns: [t.tenantId, t.partyId],
      foreignColumns: [party.tenantId, party.id],
    }).onDelete("restrict"),
    index("party_address_party_idx").on(t.tenantId, t.partyId, t.id),
    check("party_address_ubigeo_check", sql`${t.ubigeo} ~ '^[0-9]{6}$'`),
  ],
);
