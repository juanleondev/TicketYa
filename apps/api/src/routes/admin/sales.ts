import type {
  ExportBatchResponse,
  ExportsResponse,
  HeldSaleNotesResponse,
  HeldSaleNotesSummary,
  ReconcileItemResponse,
  SaleNoteDetailResponse,
  SaleNotesResponse,
  UnlistedItemsResponse,
} from "@ticketya/shared";
import {
  adminPrintDocumentRequestSchema,
  createExportRequestSchema,
  discardHeldSaleNoteRequestSchema,
  heldSaleNotesQuerySchema,
  reconcileItemRequestSchema,
  saleNotesQuerySchema,
  unlistedItemsQuerySchema,
  voidSaleNoteRequestSchema,
} from "@ticketya/shared";
import { XLSX_CONTENT_TYPE } from "@ticketya/shared/xlsx";
import { Hono } from "hono";
import { validate } from "../../lib/validator";
import { deliverSales } from "../../services/erp-delivery";
import { createExport, getExportFile, listExports } from "../../services/exports";
import {
  discardHeldSaleNote,
  getHeldSummary,
  listHeldSaleNotes,
  recordHeldSaleNote,
} from "../../services/held-sale-notes";
import {
  printSaleDocument,
  type SaleDocumentPrintResponse,
  type SaleDocumentShareResponse,
  shareSaleDocument,
} from "../../services/sale-document-print";
import { getSaleNoteDetail, listSaleNotes, voidSaleNote } from "../../services/sale-notes";
import { listUnlistedItems, reconcileItem } from "../../services/unlisted-items";
import { getVoucherFile } from "../../services/vouchers";
import type { AppEnv } from "../../types";

export const adminSaleNoteRoutes = new Hono<AppEnv>()
  .get("/", validate("query", saleNotesQuerySchema), async (c) => {
    const body: SaleNotesResponse = await listSaleNotes(c.get("db"), c.get("tenantId"), c.req.valid("query"));
    return c.json(body);
  })
  .get("/:id", async (c) => {
    const body: SaleNoteDetailResponse = {
      saleNote: await getSaleNoteDetail(c.get("db"), c.get("tenantId"), c.req.param("id")),
    };
    return c.json(body);
  })
  .post("/:id/document/print", validate("json", adminPrintDocumentRequestSchema), async (c) => {
    const body: SaleDocumentPrintResponse = await printSaleDocument(c.env, c.get("db"), {
      tenantId: c.get("tenantId"),
      saleNoteId: c.req.param("id"),
      userId: c.get("userId"),
      preview: c.req.valid("json").preview,
    });
    return c.json(body);
  })
  .post("/:id/document/share", async (c) => {
    const body: SaleDocumentShareResponse = await shareSaleDocument(c.env, c.get("db"), {
      tenantId: c.get("tenantId"),
      saleNoteId: c.req.param("id"),
      userId: c.get("userId"),
    });
    return c.json(body);
  })
  .post("/:id/void", validate("json", voidSaleNoteRequestSchema), async (c) => {
    const saleNote = await voidSaleNote(
      c.get("db"),
      c.get("tenantId"),
      c.get("userId"),
      c.req.param("id"),
      c.req.valid("json").reason,
    );
    c.executionCtx.waitUntil(deliverSales(c.env, c.get("db"), c.get("tenantId")));
    const body: SaleNoteDetailResponse = { saleNote };
    return c.json(body);
  });

/** Sales with a repeated number, kept apart until an administrator records or discards them. */
export const heldSaleNoteRoutes = new Hono<AppEnv>()
  .get("/summary", async (c) => {
    const body: HeldSaleNotesSummary = await getHeldSummary(c.get("db"), c.get("tenantId"));
    return c.json(body);
  })
  .get("/", validate("query", heldSaleNotesQuerySchema), async (c) => {
    const body: HeldSaleNotesResponse = await listHeldSaleNotes(c.get("db"), c.get("tenantId"), c.req.valid("query"));
    return c.json(body);
  })
  .post("/:id/record", async (c) => {
    await recordHeldSaleNote(c.get("db"), c.get("tenantId"), c.get("userId"), c.req.param("id"));
    c.executionCtx.waitUntil(deliverSales(c.env, c.get("db"), c.get("tenantId")));
    const body: SaleNoteDetailResponse = {
      saleNote: await getSaleNoteDetail(c.get("db"), c.get("tenantId"), c.req.param("id")),
    };
    return c.json(body);
  })
  .post("/:id/discard", validate("json", discardHeldSaleNoteRequestSchema), async (c) => {
    const { reason } = c.req.valid("json");
    await discardHeldSaleNote(c.get("db"), c.get("tenantId"), c.get("userId"), c.req.param("id"), reason);
    const body: HeldSaleNotesSummary = await getHeldSummary(c.get("db"), c.get("tenantId"));
    return c.json(body);
  });

/** Free-text items waiting to be linked to a product or confirmed. */
export const unlistedItemRoutes = new Hono<AppEnv>()
  .get("/", validate("query", unlistedItemsQuerySchema), async (c) => {
    const body: UnlistedItemsResponse = await listUnlistedItems(c.get("db"), c.get("tenantId"), c.req.valid("query"));
    return c.json(body);
  })
  .post("/:id/reconcile", validate("json", reconcileItemRequestSchema), async (c) => {
    const item = await reconcileItem(
      c.get("db"),
      c.get("tenantId"),
      c.get("userId"),
      c.req.param("id"),
      c.req.valid("json").productId,
    );
    c.executionCtx.waitUntil(deliverSales(c.env, c.get("db"), c.get("tenantId")));
    const body: ReconcileItemResponse = { item };
    return c.json(body);
  });

/** Excel exports of sale notes, stored in R2. */
export const exportRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const body: ExportsResponse = { exports: await listExports(c.get("db"), c.get("tenantId")) };
    return c.json(body);
  })
  .post("/", validate("json", createExportRequestSchema), async (c) => {
    const exportBatch = await createExport(c.env, c.get("db"), c.get("tenantId"), c.get("userId"), c.req.valid("json"));
    const body: ExportBatchResponse = { exportBatch };
    return c.json(body, 201);
  })
  .get("/:id/download", async (c) => {
    const { body, fileName } = await getExportFile(c.env, c.get("db"), c.get("tenantId"), c.req.param("id"));
    return c.body(body, 200, {
      "Content-Type": XLSX_CONTENT_TYPE,
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
    });
  });

/** Payment voucher photos attached to sale note payments. */
export const adminVoucherRoutes = new Hono<AppEnv>().get("/:id/file", async (c) => {
  const file = await getVoucherFile(c.env, c.get("db"), c.get("tenantId"), c.req.param("id"));
  return c.body(file.body, 200, { "Content-Type": file.contentType, "Cache-Control": "private, max-age=86400" });
});
