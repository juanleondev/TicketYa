import { describe, expect, it } from "vitest";
import { acceptsVoucher, planVoucherSync, UNATTACHED_VOUCHER_TTL_MS } from "./vouchers";

describe("acceptsVoucher", () => {
  it("asks for a photo on wallets and transfers only", () => {
    expect(acceptsVoucher({ kind: "wallet" })).toBe(true);
    expect(acceptsVoucher({ kind: "transfer" })).toBe(true);
    expect(acceptsVoucher({ kind: "cash" })).toBe(false);
    expect(acceptsVoucher({ kind: "card" })).toBe(false);
    expect(acceptsVoucher(undefined)).toBe(false);
  });
});

describe("planVoucherSync", () => {
  it("uploads attached photos and drops stale unattached ones", () => {
    const now = new Date("2026-12-04T12:00:00Z");
    const old = new Date(now.getTime() - UNATTACHED_VOUCHER_TTL_MS - 1).toISOString();
    const recent = new Date(now.getTime() - 60_000).toISOString();
    const plan = planVoucherSync(
      [
        { id: "attached-old", createdAt: old, saleNoteId: "note-1" },
        { id: "attached", createdAt: recent, saleNoteId: "note-2" },
        { id: "stale", createdAt: old },
        // The payment dialog may still be open with this photo.
        { id: "in-progress", createdAt: recent },
      ],
      now,
    );
    expect(plan).toEqual({ upload: ["attached-old", "attached"], discard: ["stale"] });
  });
});
