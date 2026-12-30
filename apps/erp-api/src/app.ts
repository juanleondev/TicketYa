import { Hono } from "hono";
import { logger } from "hono/logger";
import { handleError } from "./lib/errors";
import { withDb } from "./middleware/db";
import { requireSameOrigin } from "./middleware/origin";
import { requireSession } from "./middleware/session";
import { auditLogRoutes } from "./routes/audit-log";
import { authRoutes } from "./routes/auth";
import { branchRoutes } from "./routes/branches";
import { collectionRoutes } from "./routes/collections";
import { companyRoutes } from "./routes/company";
import { despatchGuideRoutes } from "./routes/despatch-guides";
import { documentSeriesRoutes } from "./routes/document-series";
import { exchangeRateRoutes } from "./routes/exchange-rates";
import { healthRoutes } from "./routes/health";
import { igvRateRoutes } from "./routes/igv-rates";
import { meRoutes } from "./routes/me";
import { partyRoutes } from "./routes/parties";
import { payableRoutes } from "./routes/payables";
import { brandRoutes, productFamilyRoutes, productGroupRoutes, unitRoutes } from "./routes/product-catalogs";
import { productRoutes } from "./routes/products";
import { publicDocumentRoutes } from "./routes/public-documents";
import { purchaseRoutes } from "./routes/purchases";
import { receivableRoutes } from "./routes/receivables";
import { refundRoutes } from "./routes/refunds";
import { registerSaleRoutes } from "./routes/register-sales";
import { salesDocumentRoutes } from "./routes/sales-documents";
import { stockRoutes } from "./routes/stock";
import { stockAdjustmentRoutes } from "./routes/stock-adjustments";
import { stockCountRoutes } from "./routes/stock-counts";
import { stockTransferRoutes } from "./routes/stock-transfers";
import { storeRoutes } from "./routes/stores";
import { sunatAccountRoutes } from "./routes/sunat-account";
import { sunatAttentionRoutes } from "./routes/sunat-attention";
import { sunatGuideAccountRoutes } from "./routes/sunat-guide-account";
import { sunatSendingRoutes } from "./routes/sunat-sending";
import { supplierPaymentRoutes } from "./routes/supplier-payments";
import { carrierRoutes, driverRoutes, vehicleRoutes } from "./routes/transport";
import { userRoutes } from "./routes/users";
import { warehouseRoutes } from "./routes/warehouses";
import type { AppEnv } from "./types";

// One line per area under `/v1`, in alphabetical order. All of them need a session.
const app = new Hono<AppEnv>()
  .basePath("/api")
  // Without the token of a link, which opens the document of a customer.
  .use(logger((line) => console.log(line.replace(/(\/public-documents\/)[^/\s]+/, "$1***"))))
  .use(withDb)
  .use(requireSameOrigin)
  .route("/auth", authRoutes)
  .route("/health", healthRoutes)
  .route("/public-documents", publicDocumentRoutes)
  .use("/v1/*", requireSession)
  .route("/v1/audit-log", auditLogRoutes)
  .route("/v1/branches", branchRoutes)
  .route("/v1/brands", brandRoutes)
  .route("/v1/carriers", carrierRoutes)
  .route("/v1/collections", collectionRoutes)
  .route("/v1/company", companyRoutes)
  .route("/v1/despatch-guides", despatchGuideRoutes)
  .route("/v1/document-series", documentSeriesRoutes)
  .route("/v1/drivers", driverRoutes)
  .route("/v1/exchange-rates", exchangeRateRoutes)
  .route("/v1/igv-rates", igvRateRoutes)
  .route("/v1/me", meRoutes)
  .route("/v1/parties", partyRoutes)
  .route("/v1/payables", payableRoutes)
  .route("/v1/product-families", productFamilyRoutes)
  .route("/v1/product-groups", productGroupRoutes)
  .route("/v1/products", productRoutes)
  .route("/v1/purchases", purchaseRoutes)
  .route("/v1/supplier-payments", supplierPaymentRoutes)
  .route("/v1/receivables", receivableRoutes)
  .route("/v1/register-sales", registerSaleRoutes)
  .route("/v1/refunds", refundRoutes)
  .route("/v1/sales-documents", salesDocumentRoutes)
  .route("/v1/stock", stockRoutes)
  .route("/v1/stock-adjustments", stockAdjustmentRoutes)
  .route("/v1/stock-counts", stockCountRoutes)
  .route("/v1/stock-transfers", stockTransferRoutes)
  .route("/v1/stores", storeRoutes)
  .route("/v1/sunat-account", sunatAccountRoutes)
  .route("/v1/sunat-guide-account", sunatGuideAccountRoutes)
  .route("/v1/sunat-attention", sunatAttentionRoutes)
  .route("/v1/sunat-sending", sunatSendingRoutes)
  .route("/v1/units", unitRoutes)
  .route("/v1/users", userRoutes)
  .route("/v1/vehicles", vehicleRoutes)
  .route("/v1/warehouses", warehouseRoutes);

app.notFound((c) => c.json({ error: "Recurso no encontrado." }, 404));
app.onError(handleError);

export { app };

/** Consumed by the web app through `hc<AppType>()` (Hono RPC). */
export type AppType = typeof app;
