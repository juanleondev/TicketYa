import type { PaymentMethod, PosBootstrapResponse, PosSeller, Product, SaleNoteInput } from "@ticketya/shared";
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

export interface LocalSaleNote extends SaleNoteInput {
  syncStatus: "pending" | "synced" | "rejected";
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

export interface OutboxEntry {
  seq?: number;
  type: "sale_note.push";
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

/** Typed values of the `meta` key/value table. */
export interface MetaValues {
  device: DeviceRegistration;
  /** Pull cursor of `GET /api/v1/pos/catalog`. */
  catalogCursor: number;
  /** Highest sale note number issued on this device for the registered series. */
  lastNumber: number;
  /** Last bootstrap, minus the parts stored in their own tables. */
  bootstrap: Omit<PosBootstrapResponse, "sellers" | "paymentMethods">;
  /** Ticket logo cached for offline printing. */
  logo: { version: string; dataUrl: string };
  /** ISO time of the last successful sync. */
  lastSyncAt: string;
}
export type MetaKey = keyof MetaValues;
export type MetaEntry = { [K in MetaKey]: { key: K; value: MetaValues[K] } }[MetaKey];

/** Register-side database: catalog cache, issued notes, bootstrap data and the sync outbox. */
export class LocalDb extends Dexie {
  products!: EntityTable<LocalProduct, "id">;
  saleNotes!: EntityTable<LocalSaleNote, "id">;
  outbox!: EntityTable<OutboxEntry, "seq">;
  meta!: EntityTable<MetaEntry, "key">;
  sellers!: EntityTable<LocalSeller, "id">;
  paymentMethods!: EntityTable<LocalPaymentMethod, "id">;
  vouchers!: EntityTable<LocalVoucher, "id">;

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
