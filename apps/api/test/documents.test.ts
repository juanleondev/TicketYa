import { env } from "cloudflare:workers";
import { newId, type PosBootstrapResponse, type RegisterResponse, type SaleNoteDetailResponse } from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import { activateDevice, createOnboardedOwner, deviceFetch } from "./helpers";

async function setup(erp = true) {
  const owner = await createOnboardedOwner();
  const { client, tenantId, onboarding } = owner;
  const setErp = (enabled: boolean) =>
    env.DB.prepare("UPDATE tenant_settings SET erp_enabled_at = ? WHERE tenant_id = ?")
      .bind(enabled ? Date.now() : null, tenantId)
      .run();
  await setErp(erp);
  const token = await activateDevice(client, onboarding.registerId);
  const documents = async () => {
    const response = await deviceFetch(token, "/v1/pos/bootstrap");
    return ((await response.json()) as PosBootstrapResponse).documents;
  };
  const setDefault = (defaultDocument: unknown, status = 200, id = onboarding.registerId) =>
    client.json<RegisterResponse>(`/v1/admin/registers/${id}`, { method: "PATCH", json: { defaultDocument } }, status);
  return { ...owner, setErp, token, documents, setDefault };
}

describe("default document of a register", () => {
  it("starts empty, reaches the register and leaves a trace", async () => {
    const { tenantId, userId, documents, setDefault } = await setup();
    expect(await documents()).toEqual({ default: null });
    expect((await setDefault("factura")).register.defaultDocument).toBe("factura");
    expect(await documents()).toEqual({ default: "factura" });
    // Repeating it changes nothing.
    await setDefault("factura");
    expect((await setDefault(null)).register.defaultDocument).toBeNull();
    expect(await documents()).toEqual({ default: null });
    const { results } = await env.DB.prepare(
      "SELECT data FROM audit_log WHERE tenant_id = ? AND user_id = ? AND action = 'set_default_document' ORDER BY created_at, id",
    )
      .bind(tenantId, userId)
      .all<{ data: string }>();
    expect(results.map((row) => JSON.parse(row.data))).toEqual([
      { from: null, to: "factura" },
      { from: "factura", to: null },
    ]);
  });

  it("does not exist without the ERP", async () => {
    const { documents, setDefault, setErp } = await setup(false);
    expect(await documents()).toBeNull();
    await setDefault("boleta", 409);
    await setErp(true);
    await setDefault("boleta");
    await setErp(false);
    expect(await documents()).toBeNull();
  });

  it("refuses wrong requests and registers of another business", async () => {
    const [mine, theirs] = [await setup(), await setup()];
    await mine.setDefault("ticket", 400);
    await mine.setDefault(undefined, 400);
    await mine.client.json(
      `/v1/admin/registers/${mine.onboarding.registerId}`,
      { method: "PATCH", json: { active: true, defaultDocument: "boleta" } },
      400,
    );
    await mine.setDefault("boleta", 404, theirs.onboarding.registerId);
    expect(await theirs.documents()).toEqual({ default: null });
  });
});

describe("sales that ask for a document", () => {
  async function push(setupResult: Awaited<ReturnType<typeof setup>>, number: number, extra: object) {
    const { tenantId, onboarding, userId, token } = setupResult;
    const method = await env.DB.prepare("SELECT id FROM payment_method WHERE tenant_id = ? AND kind = 'cash'")
      .bind(tenantId)
      .first<{ id: string }>();
    const id = newId();
    const response = await deviceFetch(token, "/v1/pos/sale-notes", {
      method: "POST",
      json: {
        saleNotes: [
          {
            id,
            storeId: onboarding.storeId,
            registerId: onboarding.registerId,
            series: "NV01",
            number,
            sellerId: userId,
            items: [{ id: newId(), productId: null, description: "Clavos", quantity: 1, unitPrice: 500, discount: 0 }],
            payments: [{ id: newId(), paymentMethodId: method?.id, amount: 500 }],
            discount: 0,
            issuedAt: new Date().toISOString(),
            ...extra,
          },
        ],
      },
    });
    return { id, status: response.status, body: await response.json() };
  }

  it("keeps what was asked for, and null from a register that has not updated", async () => {
    const context = await setup();
    const asked = await push(context, 1, { requestedDocument: "boleta" });
    const old = await push(context, 2, {});
    for (const [sale, document] of [
      [asked, "boleta"],
      [old, null],
    ] as const) {
      expect(sale.body).toEqual({ accepted: [sale.id], rejected: [] });
      const { saleNote } = await context.client.json<SaleNoteDetailResponse>(`/v1/admin/sale-notes/${sale.id}`);
      expect(saleNote.requestedDocument).toBe(document);
    }
    expect((await push(context, 3, { requestedDocument: "recibo" })).status).toBe(400);
  });

  it("accepts and keeps one saved offline if the business no longer has the ERP", async () => {
    const context = await setup();
    await context.setErp(false);
    const sale = await push(context, 1, { requestedDocument: "factura" });
    expect(sale.body).toEqual({ accepted: [sale.id], rejected: [] });
    const { saleNote } = await context.client.json<SaleNoteDetailResponse>(`/v1/admin/sale-notes/${sale.id}`);
    expect(saleNote.requestedDocument).toBe("factura");
  });
});
