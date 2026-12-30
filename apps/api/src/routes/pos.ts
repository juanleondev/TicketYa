import type { CustomerNameAnswer } from "@ticketya/contracts";
import { schema } from "@ticketya/db";
import type {
  CompanionPairResponse,
  CompanionStatus,
  PosBootstrapResponse,
  PosCashMovementsResponse,
  PosDocumentsResponse,
  PosElsewhereResponse,
  PosLiveSearchResponse,
  PosSaleNotesResponse,
  PosSearchResponse,
  PosVoucherInboxResponse,
  VoucherResponse,
} from "@ticketya/shared";
import {
  posBootstrapQuerySchema,
  posCashMovementsRequestSchema,
  posCatalogQuerySchema,
  posCustomerNameRequestSchema,
  posDocumentsRequestSchema,
  posLiveProductsRequestSchema,
  posLiveSearchQuerySchema,
  posPrintDocumentRequestSchema,
  posSaleNotesRequestSchema,
  posSearchQuerySchema,
  posShareDocumentRequestSchema,
  posVoucherInboxQuerySchema,
  voucherIdParamSchema,
  voucherUploadFormSchema,
} from "@ticketya/shared";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { fail } from "../lib/errors";
import { validate } from "../lib/validator";
import { requireDevice } from "../middleware/device";
import { listOpenLoans, pushCashMovements } from "../services/cash-movements";
import { pullProducts } from "../services/catalog";
import { listPartners } from "../services/catalog-shares";
import { getCompanionStatus, startPairing, unlinkCompanion } from "../services/companion";
import { findCustomerName } from "../services/customer-name";
import { findElsewhere } from "../services/elsewhere";
import { deliverSales } from "../services/erp-delivery";
import { getLiveSearchSettings, liveProducts, liveSearch } from "../services/live-search";
import { listPaymentMethods } from "../services/payment-methods";
import { listSynonyms } from "../services/products";
import { saveLastSync } from "../services/registers";
import {
  printSaleDocument,
  type SaleDocumentPrintResponse,
  type SaleDocumentShareResponse,
  shareSaleDocument,
} from "../services/sale-document-print";
import { registerDocuments } from "../services/sale-documents";
import { pushSaleNotes } from "../services/sale-notes";
import { semanticSearch } from "../services/semantic";
import { listPosSellers } from "../services/team";
import { findSettings, toTicketSettings } from "../services/tenant";
import { getVoucherFile, listPhoneVouchers, storeVoucher } from "../services/vouchers";
import type { AppEnv } from "../types";

/** `/api/v1/pos/*`: registered devices (`Authorization: Bearer <deviceToken>`). */
export const posRoutes = new Hono<AppEnv>()
  .use(requireDevice)
  .get("/bootstrap", validate("query", posBootstrapQuerySchema), async (c) => {
    const db = c.get("db");
    const tenantId = c.get("tenantId");
    const [settings, store, register, paymentMethods, sellers, synonyms, openLoans, live, partners] = await Promise.all(
      [
        findSettings(db, tenantId),
        db.query.store.findFirst({
          where: and(eq(schema.store.tenantId, tenantId), eq(schema.store.id, c.get("storeId"))),
          columns: { id: true, name: true, address: true, phone: true },
        }),
        db.query.register.findFirst({
          where: and(eq(schema.register.tenantId, tenantId), eq(schema.register.id, c.get("registerId"))),
          columns: { id: true, name: true, series: true, lastNumber: true, defaultDocument: true },
        }),
        listPaymentMethods(db, tenantId, true),
        listPosSellers(db, tenantId),
        listSynonyms(db, tenantId),
        listOpenLoans(db, tenantId, c.get("storeId")),
        getLiveSearchSettings(db, tenantId),
        listPartners(db, tenantId),
      ],
    );
    if (!settings || !store || !register) fail(404, "El negocio aún no está configurado.");
    if (c.req.valid("query").unsent === 0) c.executionCtx.waitUntil(saveLastSync(db, tenantId, c.get("registerId")));
    const { defaultDocument, ...posRegister } = register;
    const body: PosBootstrapResponse = {
      settings: toTicketSettings(settings),
      store,
      register: posRegister,
      paymentMethods,
      sellers,
      synonyms,
      openLoans,
      liveSearch: live,
      sharedCatalogs: partners.length > 0,
      documents: settings.erpEnabledAt ? { default: defaultDocument } : null,
    };
    return c.json(body);
  })
  .get("/catalog", validate("query", posCatalogQuerySchema), async (c) => {
    return c.json(await pullProducts(c.get("db"), c.get("tenantId"), c.req.valid("query")));
  })
  .post("/sale-notes", validate("json", posSaleNotesRequestSchema), async (c) => {
    const body: PosSaleNotesResponse = await pushSaleNotes(
      c.get("db"),
      c.get("tenantId"),
      c.req.valid("json").saleNotes,
      {
        registerId: c.get("registerId"),
        storeId: c.get("storeId"),
      },
    );
    // After the answer: the register never waits for the ERP.
    if (body.accepted.length > 0) c.executionCtx.waitUntil(deliverSales(c.env, c.get("db"), c.get("tenantId")));
    return c.json(body);
  })
  // To the ERP and back: the paper has what only the ERP knows. Nothing else of a sale waits for it.
  .post("/sale-notes/:id/document/print", validate("json", posPrintDocumentRequestSchema), async (c) => {
    const body: SaleDocumentPrintResponse = await printSaleDocument(c.env, c.get("db"), {
      tenantId: c.get("tenantId"),
      registerId: c.get("registerId"),
      saleNoteId: c.req.param("id"),
      userId: c.req.valid("json").sellerId,
      onlyCheck: c.req.valid("json").onlyCheck,
    });
    return c.json(body);
  })
  .post("/sale-notes/:id/document/share", validate("json", posShareDocumentRequestSchema), async (c) => {
    const body: SaleDocumentShareResponse = await shareSaleDocument(c.env, c.get("db"), {
      tenantId: c.get("tenantId"),
      registerId: c.get("registerId"),
      saleNoteId: c.req.param("id"),
      userId: c.req.valid("json").sellerId,
    });
    return c.json(body);
  })
  .post("/documents", validate("json", posDocumentsRequestSchema), async (c) => {
    const body: PosDocumentsResponse = await registerDocuments(c.get("db"), {
      tenantId: c.get("tenantId"),
      registerId: c.get("registerId"),
      saleNoteIds: c.req.valid("json").saleNoteIds,
    });
    return c.json(body);
  })
  // A help while typing: the sale never waits for it.
  .post("/customer-name", validate("json", posCustomerNameRequestSchema), async (c) => {
    const { success } = await c.env.CUSTOMER_NAME_LIMIT.limit({ key: c.get("registerId") });
    if (!success) fail(429, "Buscaste muchos números seguidos. Escribe el nombre a mano.");
    const body: CustomerNameAnswer = await findCustomerName(c.env, c.get("db"), {
      tenantId: c.get("tenantId"),
      ...c.req.valid("json"),
    });
    return c.json(body);
  })
  .post("/cash-movements", validate("json", posCashMovementsRequestSchema), async (c) => {
    const body: PosCashMovementsResponse = await pushCashMovements(
      c.get("db"),
      c.get("tenantId"),
      c.req.valid("json").cashMovements,
      { registerId: c.get("registerId"), storeId: c.get("storeId") },
    );
    return c.json(body);
  })
  .get("/search", validate("query", posSearchQuerySchema), async (c) => {
    const body: PosSearchResponse = await semanticSearch(c.env, c.get("db"), c.get("tenantId"), c.req.valid("query").q);
    return c.json(body);
  })
  // The store's own system: products the device's copy may not have yet.
  .get("/live-search", validate("query", posLiveSearchQuerySchema), async (c) => {
    const body: PosLiveSearchResponse = await liveSearch(
      c.env,
      c.get("db"),
      c.get("tenantId"),
      c.req.valid("query").q,
      (task) => c.executionCtx.waitUntil(task),
    );
    return c.json(body);
  })
  .post("/live-products", validate("json", posLiveProductsRequestSchema), async (c) => {
    const body: PosLiveSearchResponse = await liveProducts(
      c.env,
      c.get("db"),
      c.get("tenantId"),
      c.req.valid("json").productIds,
      (task) => c.executionCtx.waitUntil(task),
      c.get("storeId"),
    );
    return c.json(body);
  })
  // The same or similar products in the businesses that share their catalog with this one.
  .get("/products/:id/elsewhere", async (c) => {
    const products = await findElsewhere(c.env, c.get("db"), c.get("tenantId"), c.req.param("id"), (task) =>
      c.executionCtx.waitUntil(task),
    );
    const body: PosElsewhereResponse = { products };
    return c.json(body);
  })
  // Payment voucher photos: taken on the register, or sent by its linked phone.
  .put(
    "/vouchers/:id",
    validate("param", voucherIdParamSchema),
    validate("form", voucherUploadFormSchema),
    async (c) => {
      const voucher = await storeVoucher(c.env, c.get("db"), {
        tenantId: c.get("tenantId"),
        registerId: c.get("registerId"),
        id: c.req.valid("param").id,
        source: "register",
        file: c.req.valid("form").file,
      });
      const body: VoucherResponse = { voucher };
      return c.json(body);
    },
  )
  .get("/vouchers", validate("query", posVoucherInboxQuerySchema), async (c) => {
    const vouchers = await listPhoneVouchers(
      c.get("db"),
      c.get("tenantId"),
      c.get("registerId"),
      new Date(c.req.valid("query").since),
    );
    const body: PosVoucherInboxResponse = { vouchers };
    return c.json(body);
  })
  .get("/vouchers/:id/file", async (c) => {
    const file = await getVoucherFile(c.env, c.get("db"), c.get("tenantId"), c.req.param("id"), c.get("registerId"));
    return c.body(file.body, 200, { "Content-Type": file.contentType, "Cache-Control": "private, max-age=86400" });
  })
  // Linked phone of this register.
  .get("/companion", async (c) => {
    const body: CompanionStatus = await getCompanionStatus(c.get("db"), c.get("tenantId"), c.get("registerId"));
    return c.json(body);
  })
  .post("/companion/pair", async (c) => {
    const body: CompanionPairResponse = await startPairing(c.get("db"), c.get("tenantId"), c.get("registerId"));
    return c.json(body, 201);
  })
  .delete("/companion", async (c) => {
    const db = c.get("db");
    await unlinkCompanion(db, c.get("tenantId"), c.get("registerId"));
    const body: CompanionStatus = await getCompanionStatus(db, c.get("tenantId"), c.get("registerId"));
    return c.json(body);
  });
