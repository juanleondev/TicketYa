/**
 * Sample messages used by the tests of TicketYa and the ERP
 * (`@ticketya/contracts/samples`): what one side builds in its tests is what
 * the other side reads in its own. Everything here is made up.
 */
import type { Message } from "./message";

const TENANT = "tenant-sample";
/** Two branches, because anything kept per branch is tested with at least two. */
const CENTRO = { branchId: "01980000-0000-7000-8000-0000000000b1", branchName: "Centro", storeId: "store-centro" };
const NORTE = { branchId: "01980000-0000-7000-8000-0000000000b2", branchName: "Norte", storeId: "store-norte" };
const DRILL = "01980000-0000-7000-8000-0000000000a1";
const CABLE = "01980000-0000-7000-8000-0000000000a2";
const FACTURA_SALE = "01980000-0000-7000-8000-0000000000c1";
const PLAIN_SALE = "01980000-0000-7000-8000-0000000000c2";
const FREE_TEXT_ITEM = "01980000-0000-7000-8000-0000000000d3";
const VOID_REQUEST = "01980000-0000-7000-8000-000000000003";
const DOCUMENT = "01980000-0000-7000-8000-0000000000e1";

const envelope = (n: number, occurredAt: string) => ({
  id: `01980000-0000-7000-8000-${String(n).padStart(12, "0")}`,
  version: 1 as const,
  tenantId: TENANT,
  occurredAt,
});

const drill = {
  id: DRILL,
  sku: "TAL-650",
  barcode: "7750000000017",
  alias: "GSB650",
  name: "Taladro percutor 650 W",
  description: null,
  brand: "Marca Uno",
  category: "Herramientas",
  unit: "UND",
  salePrice: 25_990,
  salePriceUsd: null,
  active: true,
  stock: [
    { ...CENTRO, quantity: 4 },
    { ...NORTE, quantity: 0 },
  ],
  updatedAt: "2026-12-01T14:00:00.000Z",
};

const cable = {
  id: CABLE,
  sku: "CAB-14",
  barcode: null,
  alias: null,
  name: "Cable eléctrico 14 AWG",
  description: "Por metro",
  brand: null,
  category: "Electricidad",
  unit: "MTR",
  salePrice: 333,
  salePriceUsd: 90,
  active: true,
  stock: [
    { ...CENTRO, quantity: 120.125 },
    { ...NORTE, quantity: -2.5 },
  ],
  updatedAt: "2026-12-01T14:05:00.000Z",
};

const issuedFactura = {
  id: DOCUMENT,
  type: "factura",
  series: "F001",
  number: 57,
  state: "accepted",
  total: 29_899,
  reason: null,
  pdfPath: `/v1/documents/${DOCUMENT}/pdf`,
  qrText: "20000000001|01|F001|00000057|45.61|298.99|2026-12-02|6|20000000001|",
  issuedAt: "2026-12-02T15:01:00.000Z",
} as const;

export const samples = {
  catalogChanges: {
    ...envelope(1, "2026-12-01T14:06:00.000Z"),
    type: "catalog.changes",
    data: { products: [drill, cable], cursor: "42", hasMore: false },
  },

  catalogLookup: {
    ...envelope(8, "2026-12-01T14:07:00.000Z"),
    type: "catalog.lookup",
    data: { products: [drill] },
  },

  /** Fractional quantity, line and sale discounts, a free-text item and two payments. */
  saleWithFactura: {
    ...envelope(2, "2026-12-02T15:00:30.000Z"),
    type: "sale_note.issued",
    data: {
      saleNoteId: FACTURA_SALE,
      series: "NV01",
      number: 123,
      store: { id: CENTRO.storeId, name: "Tienda Centro" },
      register: { id: "register-1", name: "Caja 1" },
      seller: { id: "seller-1", name: "Vendedora de prueba" },
      customer: { docType: "ruc", docNumber: "20000000001", name: "Empresa de Prueba S.A.C." },
      requestedDocument: "factura",
      currency: "PEN",
      pricesIncludeIgv: true,
      items: [
        {
          id: "01980000-0000-7000-8000-0000000000d1",
          source: "erp",
          productId: DRILL,
          description: "Taladro percutor 650 W",
          quantity: 1,
          unitPrice: 25_990,
          discount: 990,
          total: 25_000,
        },
        {
          id: "01980000-0000-7000-8000-0000000000d2",
          source: "erp",
          productId: CABLE,
          description: "Cable eléctrico 14 AWG",
          // 12.375 × 333 = 4120.875 céntimos: the line is charged at 4121.
          quantity: 12.375,
          unitPrice: 333,
          discount: 0,
          total: 4_121,
        },
        {
          id: FREE_TEXT_ITEM,
          source: "free_text",
          productId: null,
          description: "Cinta aislante negra",
          quantity: 2,
          unitPrice: 450,
          discount: 0,
          total: 900,
        },
      ],
      subtotal: 31_011,
      itemsDiscount: 990,
      discount: 122,
      total: 29_899,
      payments: [
        {
          id: "01980000-0000-7000-8000-0000000000f1",
          kind: "cash",
          methodName: "Efectivo",
          amount: 10_000,
          reference: null,
        },
        {
          id: "01980000-0000-7000-8000-0000000000f2",
          kind: "wallet",
          methodName: "Yape",
          amount: 19_899,
          reference: "00123456",
        },
      ],
      note: "Entregar en puerta 2",
      issuedAt: "2026-12-02T10:00:00-05:00",
      receivedAt: "2026-12-02T15:00:30.000Z",
    },
  },

  /** Sold offline in the other branch and received two days later, without a customer or a document. */
  saleWithoutDocument: {
    ...envelope(4, "2026-12-04T13:00:00.000Z"),
    type: "sale_note.issued",
    data: {
      saleNoteId: PLAIN_SALE,
      series: "NV02",
      number: 8,
      store: { id: NORTE.storeId, name: "Tienda Norte" },
      register: { id: "register-2", name: "Caja 2" },
      seller: { id: "seller-2", name: "Vendedor de prueba" },
      customer: null,
      requestedDocument: null,
      currency: "PEN",
      pricesIncludeIgv: true,
      items: [
        {
          id: "01980000-0000-7000-8000-0000000000d4",
          source: "erp",
          productId: CABLE,
          description: "Cable eléctrico 14 AWG",
          quantity: 3,
          unitPrice: 333,
          discount: 0,
          total: 999,
        },
        {
          // The register still had a product of the previous catalog source.
          id: "01980000-0000-7000-8000-0000000000d5",
          source: "other",
          productId: null,
          description: "Foco LED 9 W",
          quantity: 1,
          unitPrice: 501,
          discount: 0,
          total: 501,
        },
      ],
      subtotal: 1_500,
      itemsDiscount: 0,
      discount: 0,
      total: 1_500,
      payments: [
        {
          id: "01980000-0000-7000-8000-0000000000f3",
          kind: "cash",
          methodName: "Efectivo",
          amount: 1_500,
          reference: null,
        },
      ],
      note: null,
      issuedAt: "2026-12-02T18:30:00-05:00",
      receivedAt: "2026-12-04T13:00:00.000Z",
    },
  },

  saleVoided: {
    id: VOID_REQUEST,
    version: 1,
    tenantId: TENANT,
    occurredAt: "2026-12-03T16:00:00.000Z",
    type: "sale_note.voided",
    data: {
      saleNoteId: FACTURA_SALE,
      series: "NV01",
      number: 123,
      store: { id: CENTRO.storeId, name: "Tienda Centro" },
      reason: "El cliente devolvió la compra",
      saleWasSent: true,
      voidedBy: { id: "admin-1", name: "Administradora de prueba" },
      voidedAt: "2026-12-03T16:00:00.000Z",
    },
  },

  itemLinked: {
    ...envelope(5, "2026-12-03T09:00:00.000Z"),
    type: "sale_note.item_linked",
    data: {
      saleNoteId: FACTURA_SALE,
      store: { id: CENTRO.storeId, name: "Tienda Centro" },
      itemId: FREE_TEXT_ITEM,
      source: "erp",
      productId: DRILL,
      linkedAt: "2026-12-03T09:00:00.000Z",
    },
  },

  documentAccepted: {
    ...envelope(6, "2026-12-02T15:02:00.000Z"),
    type: "document.status",
    data: { saleNoteId: FACTURA_SALE, revision: 2, document: issuedFactura, void: null, creditNotes: [] },
  },

  /** The whole sale voided with a credit note, e.g. because the customer already has the document. */
  documentVoidedByCreditNote: {
    ...envelope(7, "2026-12-03T16:05:00.000Z"),
    type: "document.status",
    data: {
      saleNoteId: FACTURA_SALE,
      revision: 4,
      document: issuedFactura,
      void: { requestId: VOID_REQUEST, state: "accepted", reason: null },
      creditNotes: [
        {
          id: "01980000-0000-7000-8000-0000000000e2",
          series: "FC01",
          number: 3,
          state: "accepted",
          amount: 29_899,
          pdfPath: "/v1/credit-notes/01980000-0000-7000-8000-0000000000e2/pdf",
        },
      ],
    },
  },

  /** The document itself was voided at SUNAT. */
  documentVoided: {
    ...envelope(11, "2026-12-03T16:05:00.000Z"),
    type: "document.status",
    data: {
      saleNoteId: FACTURA_SALE,
      revision: 4,
      document: { ...issuedFactura, state: "voided" },
      void: { requestId: VOID_REQUEST, state: "accepted", reason: null },
      creditNotes: [],
    },
  },

  voidInProgress: {
    ...envelope(12, "2026-12-03T16:00:10.000Z"),
    type: "document.status",
    data: {
      saleNoteId: FACTURA_SALE,
      revision: 3,
      document: issuedFactura,
      void: { requestId: VOID_REQUEST, state: "pending", reason: null },
      creditNotes: [],
    },
  },

  /** The sale stays valid in both products. */
  voidRejected: {
    ...envelope(13, "2026-12-03T16:05:00.000Z"),
    type: "document.status",
    data: {
      saleNoteId: FACTURA_SALE,
      revision: 4,
      document: issuedFactura,
      void: { requestId: VOID_REQUEST, state: "rejected", reason: "SUNAT no aceptó la anulación." },
      creditNotes: [],
    },
  },

  /** Voided before its document reached SUNAT; it already had a number, which is not used again. */
  documentCancelled: {
    ...envelope(14, "2026-12-03T16:05:00.000Z"),
    type: "document.status",
    data: {
      saleNoteId: FACTURA_SALE,
      revision: 4,
      document: { ...issuedFactura, state: "cancelled", pdfPath: null, qrText: null },
      void: { requestId: VOID_REQUEST, state: "accepted", reason: null },
      creditNotes: [],
    },
  },

  /** Voided in the ERP; the customer never asked for a document. */
  saleVoidedWithoutDocument: {
    ...envelope(10, "2026-12-05T15:00:00.000Z"),
    type: "document.status",
    data: {
      saleNoteId: PLAIN_SALE,
      revision: 1,
      document: null,
      void: { requestId: null, state: "accepted", reason: null },
      creditNotes: [],
    },
  },

  /** `saleWithFactura`, if it had hundreds of lines. */
  largeSale: {
    ...envelope(15, "2026-12-02T15:00:30.000Z"),
    type: "message.large",
    data: { type: "sale_note.issued" },
  },

  /** The sale reached the ERP but its RUC is wrong. */
  receiptInReview: {
    ...envelope(9, "2026-12-02T15:00:40.000Z"),
    type: "message.receipt",
    data: {
      messageId: "01980000-0000-7000-8000-000000000002",
      outcome: "in_review",
      reason: "El RUC del cliente no es válido.",
    },
  },
} as const satisfies Record<string, Message>;
