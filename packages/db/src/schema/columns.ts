import { integer, text } from "drizzle-orm/sqlite-core";

export const id = () => text("id").primaryKey();

export const tenantId = () => text("tenant_id").notNull();

export const timestamps = {
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdateFn(() => new Date()),
};

/** Amount in integer céntimos. */
export const cents = (name: string) => integer(name).notNull().default(0);
