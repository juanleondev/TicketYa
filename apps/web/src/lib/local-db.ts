import type {
  CashMovementInput,
  PaymentMethod,
  PosBootstrapResponse,
  PosDocumentsResponse,
  PosSeller,
  Product,
  SaleNoteInput,
} from "@ticketya/shared";
import Dexie, { type EntityTable } from "dexie";

export interface LocalProduct extends Product {
  /** Output of `buildSearchText`, used by the local search index. */
  searchText: string;
}

/** What a ticket needs beyond the note itself, captured when it is issued so reprints match. */
export interface SaleNotePrintInfo {
  sellerName: string;
  /** Payment method names by id. */
  paymentMethodNames: Record<string, string>;
  /** Change handed back for cash payments, in céntimos. */
  change: number | null;
}

/**
 * Where a record created on the device stands with the server. `held`: the server has the sale apart, because
 * its number is repeated. `discarded`: an administrator decided that it was not another sale. Both stay in the
 * outbox, so that each sync asks again: either can still be recorded.
 */
export type LocalSyncStatus = "pending" | "synced" | "rejected" | "held" | "discarded";

export interface LocalSaleNote extends SaleNoteInput {
  syncStatus: LocalSyncStatus;
  rejectReason?: string;
  /** ISO time the server accepted the note. */
  syncedAt?: string;
  /** Not sent to the API. Optional for notes stored before it existed. */
  printInfo?: SaleNotePrintInfo;
}

/** Voucher photo taken on this register, kept until the sync engine uploads it. */
export interface LocalVoucher {
  /** UUIDv7, also the `voucherId` of the payment that uses it. */
  id: string;
  blob: Blob;
  createdAt: string;
  /** Set when a note using the photo is issued; photos never attached are discarded. */
  saleNoteId?: string;
}

/** Cash put into or taken out of the drawer on this device; synced through the outbox like notes. */
export interface LocalCashMovement extends CashMovementInput {
  syncStatus: Exclude<LocalSyncStatus, "held" | "discarded">;
  rejectReason?: string;
  /** ISO time the server accepted the movement. */
  syncedAt?: string;
  /** Seller name for the list and the printed voucher. Not sent to the API. */
  sellerName?: string;
}

export interface OutboxEntry {
  seq?: number;
  /** Each type is pushed by its own `processOutbox` run, in `seq` order. */
  type: "sale_note.push" | "cash_movement.push";
  entityId: string;
  createdAt: string;
  attempts: number;
}

/** Seller allowed to unlock the POS with a PIN (from bootstrap). */
export type LocalSeller = PosSeller;

/** Active payment method (from bootstrap). */
export type LocalPaymentMethod = PaymentMethod;

/** Register this browser is activated for. Written only through `@/lib/device`. */
export interface DeviceRegistration {
  /** Device token issued by `POST /api/v1/admin/registers/:id/activate`. */
  token: string;
  registerId: string;
  storeId: string;
  series: string;
  /** Server `lastNumber` when the device was activated. */
  lastNumber: number;
  activatedAt: string;
}

/** What `POST /api/v1/pos/documents` last said of a sale. */
export type LocalNoteDocument = PosDocumentsResponse["documents"][number];

/** Typed values of the `meta` key/value table. */
export interface MetaValues {
  device: DeviceRegistration;
  /** Pull cursor of `GET /api/v1/pos/catalog`. */
  catalogCursor: number;
  /** Highest sale note number issued on this device for the registered series. */
  lastNumber: number;
  /** Last bootstrap, minus the parts stored in their own tables. */
  bootstrap: Omit<PosBootstrapResponse, "sellers" | "paymentMethods">;
  /**
   * ISO time the last bootstrap was requested. Movements synced before it are
   * already counted in its `openLoans`; later ones are not yet.
   */
  bootstrapAt: string;
  /**
   * An admin deactivated this register: it sends what it has but must not sell.
   * Kept here so a reload without connection, a failed sync or a token replaced
   * meanwhile does not bring the sale screen back; only a bootstrap or a new
   * activation clears it.
   */
  deactivated: true;
  /** Ticket logo cached for offline printing. */
  logo: { version: string; dataUrl: string };
  /** ISO time of the last successful sync. */
  lastSyncAt: string;
}
export type MetaKey = keyof MetaValues;
export type MetaEntry = { [K in MetaKey]: { key: K; value: MetaValues[K] } }[MetaKey];

/** Register-side database: catalog cache, issued notes, cash movements, bootstrap data and the sync outbox. */
export class LocalDb extends Dexie {
  products!: EntityTable<LocalProduct, "id">;
  saleNotes!: EntityTable<LocalSaleNote, "id">;
  cashMovements!: EntityTable<LocalCashMovement, "id">;
  outbox!: EntityTable<OutboxEntry, "seq">;
  meta!: EntityTable<MetaEntry, "key">;
  sellers!: EntityTable<LocalSeller, "id">;
  paymentMethods!: EntityTable<LocalPaymentMethod, "id">;
  vouchers!: EntityTable<LocalVoucher, "id">;
  /** The last that the server said of each sale: whether it is void, and how its document is going. */
  noteDocuments!: EntityTable<LocalNoteDocument, "saleNoteId">;

  constructor() {
    super("ticketya");
    // Keep old versions declared so existing browsers upgrade in place.
    this.version(1).stores({
      products: "id, version, barcode, sku",
      saleNotes: "id, &[series+number], issuedAt, syncStatus",
      outbox: "++seq, entityId",
      meta: "key",
    });
    this.version(2).stores({
      products: "id, version, barcode, sku",
      saleNotes: "id, &[series+number], issuedAt, syncStatus",
      outbox: "++seq, entityId",
      meta: "key",
      sellers: "id",
      paymentMethods: "id, sortOrder",
    });
    this.version(3).stores({
      products: "id, version, barcode, sku",
      saleNotes: "id, &[series+number], issuedAt, syncStatus",
      outbox: "++seq, entityId",
      meta: "key",
      sellers: "id",
      paymentMethods: "id, sortOrder",
      vouchers: "id, createdAt",
    });
    this.version(4).stores({
      products: "id, version, barcode, sku",
      saleNotes: "id, &[series+number], issuedAt, syncStatus",
      outbox: "++seq, entityId",
      meta: "key",
      sellers: "id",
      paymentMethods: "id, sortOrder",
      vouchers: "id, createdAt",
      cashMovements: "id, occurredAt, syncStatus, relatedMovementId",
    });
    this.version(5).stores({ noteDocuments: "saleNoteId" });
  }
}

export const localDb = new LocalDb();

export async function getMeta<K extends MetaKey>(key: K): Promise<MetaValues[K] | undefined> {
  const entry = await localDb.meta.get(key);
  return entry?.value as MetaValues[K] | undefined;
}

export async function setMeta<K extends MetaKey>(key: K, value: MetaValues[K]): Promise<void> {
  await localDb.meta.put({ key, value } as MetaEntry);
}
