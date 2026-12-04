import { env, exports } from "cloudflare:workers";
import type {
  CompanionClaimResponse,
  CompanionInfo,
  CompanionPairResponse,
  CompanionStatus,
  PaymentMethodsResponse,
  PosSaleNotesResponse,
  PosVoucherInboxResponse,
  SaleNoteDetailResponse,
  SaleNoteInput,
  SellerResponse,
  VoucherResponse,
} from "@ticketya/shared";
import { newId } from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import { activateDevice, BASE, createOnboardedOwner, deviceFetch } from "./helpers";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

function photoForm(bytes: Uint8Array, type = "image/jpeg"): FormData {
  const form = new FormData();
  form.append("file", new File([bytes], "voucher.jpg", { type }));
  return form;
}

/** Fetch as a linked phone. */
function phoneFetch(token: string | null, path: string, init: RequestInit & { json?: unknown } = {}) {
  const { json, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (json !== undefined) headers.set("content-type", "application/json");
  return exports.default.fetch(`${BASE}${path}`, {
    ...rest,
    headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
}

/** Onboarded tenant with an activated "Caja 1", a seller and the Yape method. */
async function setupRegister() {
  const owner = await createOnboardedOwner();
  const { client, onboarding } = owner;
  const token = await activateDevice(client, onboarding.registerId);
  const { seller } = await client.json<SellerResponse>(
    "/v1/admin/sellers",
    { method: "POST", json: { name: "Ana", pin: "1234" } },
    201,
  );
  const { paymentMethods } = await client.json<PaymentMethodsResponse>("/v1/admin/payment-methods");
  const yape = paymentMethods.find((m) => m.name === "Yape");
  if (!yape) throw new Error("No Yape method");

  const buildNote = (voucherId: string | null): SaleNoteInput => ({
    id: newId(),
    storeId: onboarding.storeId,
    registerId: onboarding.registerId,
    series: "NV01",
    number: 1,
    sellerId: seller.id,
    items: [{ id: newId(), productId: null, description: "Copper elbow", quantity: 1, unitPrice: 4500, discount: 0 }],
    payments: [{ id: newId(), paymentMethodId: yape.id, amount: 4500, reference: "123456", voucherId }],
    discount: 0,
    issuedAt: "2026-12-04T10:00:00-05:00",
  });
  return { ...owner, token, buildNote };
}

async function pair(token: string): Promise<CompanionPairResponse> {
  const response = await deviceFetch(token, "/v1/pos/companion/pair", { method: "POST" });
  expect(response.status).toBe(201);
  return response.json<CompanionPairResponse>();
}

async function claim(code: string): Promise<CompanionClaimResponse> {
  const response = await phoneFetch(null, "/v1/companion/claim", { method: "POST", json: { code } });
  expect(response.status).toBe(201);
  return response.json<CompanionClaimResponse>();
}

describe("payment vouchers taken on the register", () => {
  it("uploads idempotently and shows the photo on the admin sale note", async () => {
    const register = await setupRegister();
    const voucherId = newId();

    // The note can reach the server before its photo (the register was offline when it took it).
    const note = register.buildNote(voucherId);
    const push = await deviceFetch(register.token, "/v1/pos/sale-notes", {
      method: "POST",
      json: { saleNotes: [note] },
    });
    expect((await push.json<PosSaleNotesResponse>()).accepted).toEqual([note.id]);
    let detail = await register.client.json<SaleNoteDetailResponse>(`/v1/admin/sale-notes/${note.id}`);
    expect(detail.saleNote.payments[0]).toMatchObject({ voucherId, voucherUploaded: false });

    for (let attempt = 0; attempt < 2; attempt++) {
      const upload = await deviceFetch(register.token, `/v1/pos/vouchers/${voucherId}`, {
        method: "PUT",
        body: photoForm(JPEG),
      });
      expect(upload.status).toBe(200);
      expect((await upload.json<VoucherResponse>()).voucher).toMatchObject({ id: voucherId, source: "register" });
    }

    detail = await register.client.json<SaleNoteDetailResponse>(`/v1/admin/sale-notes/${note.id}`);
    expect(detail.saleNote.payments[0]).toMatchObject({ voucherId, voucherUploaded: true });
    const file = await register.client.fetch(`/v1/admin/vouchers/${voucherId}/file`);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("image/jpeg");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(JPEG);
  });

  it("stores the type found in the bytes and rejects files that are not images", async () => {
    const register = await setupRegister();
    const id = newId();
    // Declared as JPEG but the bytes are a PNG.
    const upload = await deviceFetch(register.token, `/v1/pos/vouchers/${id}`, {
      method: "PUT",
      body: photoForm(PNG, "image/jpeg"),
    });
    expect(upload.status).toBe(200);
    const file = await deviceFetch(register.token, `/v1/pos/vouchers/${id}/file`);
    expect(file.headers.get("content-type")).toBe("image/png");

    const text = await deviceFetch(register.token, `/v1/pos/vouchers/${newId()}`, {
      method: "PUT",
      body: photoForm(new TextEncoder().encode("not an image at all")),
    });
    expect(text.status).toBe(400);
    const badId = await deviceFetch(register.token, "/v1/pos/vouchers/not-a-uuid", {
      method: "PUT",
      body: photoForm(JPEG),
    });
    expect(badId.status).toBe(400);
  });
});

describe("linked phone", () => {
  it("pairs with a one-time code and sends photos to the register", async () => {
    const register = await setupRegister();
    const before = await deviceFetch(register.token, "/v1/pos/companion");
    expect((await before.json<CompanionStatus>()).status).toBe("none");

    const { code, status } = await pair(register.token);
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(status.status).toBe("pairing");

    // Typed by hand: lowercase and with a separator still works.
    const linked = await claim(`${code.slice(0, 3).toLowerCase()}-${code.slice(3)}`);
    expect(linked).toMatchObject({
      businessName: "Ferretería El Tornillo",
      storeName: "Tienda principal",
      registerName: "Caja 1",
    });
    // The code works only once.
    const reuse = await phoneFetch(null, "/v1/companion/claim", { method: "POST", json: { code } });
    expect(reuse.status).toBe(404);

    const companion = await deviceFetch(register.token, "/v1/pos/companion");
    const { status: linkedStatus, serverTime } = await companion.json<CompanionStatus>();
    expect(linkedStatus).toBe("linked");
    const me = await phoneFetch(linked.token, "/v1/companion/me");
    expect((await me.json<CompanionInfo>()).registerName).toBe("Caja 1");

    const voucherId = newId();
    const upload = await phoneFetch(linked.token, `/v1/companion/vouchers/${voucherId}`, {
      method: "PUT",
      body: photoForm(JPEG),
    });
    expect(upload.status).toBe(200);

    const inbox = await deviceFetch(register.token, `/v1/pos/vouchers?since=${encodeURIComponent(serverTime)}`);
    const { vouchers } = await inbox.json<PosVoucherInboxResponse>();
    expect(vouchers.map((v) => [v.id, v.source])).toEqual([[voucherId, "phone"]]);
    const later = await deviceFetch(
      register.token,
      `/v1/pos/vouchers?since=${encodeURIComponent(vouchers[0]?.createdAt ?? "")}`,
    );
    expect((await later.json<PosVoucherInboxResponse>()).vouchers).toEqual([]);
    expect((await deviceFetch(register.token, `/v1/pos/vouchers/${voucherId}/file`)).status).toBe(200);
  });

  it("stops the phone when the register unlinks it, pairs again or the phone unlinks itself", async () => {
    const register = await setupRegister();
    const first = await claim((await pair(register.token)).code);

    const unlink = await deviceFetch(register.token, "/v1/pos/companion", { method: "DELETE" });
    expect((await unlink.json<CompanionStatus>()).status).toBe("none");
    expect((await phoneFetch(first.token, "/v1/companion/me")).status).toBe(401);

    const second = await claim((await pair(register.token)).code);
    const { code: pendingCode } = await pair(register.token);
    // A new code replaces the linked phone and is itself still unclaimed.
    expect((await phoneFetch(second.token, "/v1/companion/me")).status).toBe(401);
    const third = await claim(pendingCode);

    expect((await phoneFetch(third.token, "/v1/companion/me", { method: "DELETE" })).status).toBe(204);
    expect((await phoneFetch(third.token, "/v1/companion/me")).status).toBe(401);
    const upload = await phoneFetch(third.token, `/v1/companion/vouchers/${newId()}`, {
      method: "PUT",
      body: photoForm(JPEG),
    });
    expect(upload.status).toBe(401);
  });

  it("rejects expired codes and phones of deactivated registers", async () => {
    const register = await setupRegister();
    const { code } = await pair(register.token);
    await env.DB.prepare("UPDATE companion_link SET pair_code_expires_at = ? WHERE register_id = ?")
      .bind(Date.now() - 1000, register.onboarding.registerId)
      .run();
    expect((await phoneFetch(null, "/v1/companion/claim", { method: "POST", json: { code } })).status).toBe(404);

    const phone = await claim((await pair(register.token)).code);
    await env.DB.prepare("UPDATE register SET active = 0 WHERE id = ?").bind(register.onboarding.registerId).run();
    expect((await phoneFetch(phone.token, "/v1/companion/me")).status).toBe(401);
  });
});

describe("voucher tenant isolation", () => {
  it("keeps photos inside their tenant and register", async () => {
    const a = await setupRegister();
    const b = await setupRegister();
    const phone = await claim((await pair(a.token)).code);
    const voucherId = newId();
    await phoneFetch(phone.token, `/v1/companion/vouchers/${voucherId}`, { method: "PUT", body: photoForm(JPEG) });

    expect((await deviceFetch(b.token, `/v1/pos/vouchers/${voucherId}/file`)).status).toBe(404);
    expect((await b.client.fetch(`/v1/admin/vouchers/${voucherId}/file`)).status).toBe(404);
    const since = encodeURIComponent(new Date(0).toISOString());
    const inbox = await deviceFetch(b.token, `/v1/pos/vouchers?since=${since}`);
    expect((await inbox.json<PosVoucherInboxResponse>()).vouchers).toEqual([]);
    // B cannot overwrite A's photo by reusing its id.
    const overwrite = await deviceFetch(b.token, `/v1/pos/vouchers/${voucherId}`, {
      method: "PUT",
      body: photoForm(PNG, "image/png"),
    });
    expect(overwrite.status).toBe(409);
    const file = await a.client.fetch(`/v1/admin/vouchers/${voucherId}/file`);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(JPEG);
  });
});
