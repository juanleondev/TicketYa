import type { Product, SaleNoteInput } from "@ticketya/shared";
import Dexie, { type EntityTable } from "dexie";

export interface LocalProduct extends Product {
  /** Output of `buildSearchText`, used by the local search index. */
  searchText: string;
}

export interface LocalSaleNote extends SaleNoteInput {
  syncStatus: "pending" | "synced" | "rejected";
  rejectReason?: string;
}

export interface OutboxEntry {
  seq?: number;
  type: "sale_note.push";
  entityId: string;
  createdAt: string;
  attempts: number;
}

export interface MetaEntry {
  key: "catalogCursor" | "registerId" | "storeId" | "series" | "lastNumber";
  value: string | number;
}

/** Register-side database: catalog cache, issued notes and the sync outbox. */
export class LocalDb extends Dexie {
  products!: EntityTable<LocalProduct, "id">;
  saleNotes!: EntityTable<LocalSaleNote, "id">;
  outbox!: EntityTable<OutboxEntry, "seq">;
  meta!: EntityTable<MetaEntry, "key">;

  constructor() {
    super("ticketya");
    this.version(1).stores({
      products: "id, version, barcode, sku",
      saleNotes: "id, &[series+number], issuedAt, syncStatus",
      outbox: "++seq, entityId",
      meta: "key",
    });
  }
}

export const localDb = new LocalDb();
