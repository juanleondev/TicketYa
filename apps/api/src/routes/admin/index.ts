import { Hono } from "hono";
import { requireAdmin } from "../../middleware/admin";
import type { AppEnv } from "../../types";
import { accountRoutes } from "./account";
import { adminCashMovementRoutes } from "./cash";
import { adminConnectorRoutes, adminProductRoutes } from "./catalog";
import { catalogShareRoutes } from "./catalog-shares";
import { erpDeliveryRoutes } from "./erp-deliveries";
import { registerRoutes, storeRoutes } from "./registers";
import { adminSaleNoteRoutes, adminVoucherRoutes, exportRoutes, heldSaleNoteRoutes, unlistedItemRoutes } from "./sales";
import { settingsRoutes } from "./settings";
import { paymentMethodRoutes, sellerRoutes } from "./team";

/** `/api/v1/admin/*`: Better Auth session, active organization, role owner or admin. */
export const adminRoutes = new Hono<AppEnv>()
  .use(requireAdmin)
  .route("/", accountRoutes)
  .route("/settings", settingsRoutes)
  .route("/stores", storeRoutes)
  .route("/registers", registerRoutes)
  .route("/sellers", sellerRoutes)
  .route("/payment-methods", paymentMethodRoutes)
  .route("/connectors", adminConnectorRoutes)
  .route("/products", adminProductRoutes)
  .route("/catalog-shares", catalogShareRoutes)
  .route("/sale-notes", adminSaleNoteRoutes)
  .route("/held-sale-notes", heldSaleNoteRoutes)
  .route("/cash-movements", adminCashMovementRoutes)
  .route("/unlisted-items", unlistedItemRoutes)
  .route("/erp-deliveries", erpDeliveryRoutes)
  .route("/exports", exportRoutes)
  .route("/vouchers", adminVoucherRoutes);
