import { env } from "cloudflare:workers";
import { createDb } from "@ticketya/db";
import type {
  CashMovementInput,
  ExportBatchResponse,
  ExportsResponse,
  PaymentMethodsResponse,
  SaleNoteInput,
  SaleNotesResponse,
  SellerResponse,
} from "@ticketya/shared";
import { newId, toLimaExcelSerial } from "@ticketya/shared";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { createExport } from "../src/services/exports";
import { activateDevice, createOnboardedOwner, deviceFetch } from "./helpers";

async function setup() {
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
  if (!yape) throw new Error("No Yape");

  const note = (number: number, issuedAt: string): SaleNoteInput => ({
    id: newId(),
    storeId: onboarding.storeId,
    registerId: onboarding.registerId,
    series: "NV01",
    number,
    sellerId: seller.id,
    customer: { docType: "dni", docNumber: "12345678", name: "Juan Pérez" },
    items: [
      { id: newId(), productId: null, description: "PVC pipe 1/2 in", quantity: 1.5, unitPrice: 1000, discount: 100 },
    ],
    payments: [{ id: newId(), paymentMethodId: yape.id, amount: 1400, reference: "OP-123" }],
    discount: 0,
    issuedAt,
  });
  const notes = [note(1, "2026-11-30T08:15:00-05:00"), note(2, "2026-12-01T23:59:00-05:00")];
  const outOfRange = note(3, "2026-12-02T00:00:00-05:00");
  const response = await deviceFetch(token, "/v1/pos/sale-notes", {
    method: "POST",
    json: { saleNotes: [...notes, outOfRange] },
  });
  expect((await response.json<{ accepted: string[] }>()).accepted).toHaveLength(3);

  const movement = (overrides: Partial<CashMovementInput>): CashMovementInput => ({
    id: newId(),
    storeId: onboarding.storeId,
    registerId: onboarding.registerId,
    userId: seller.id,
    direction: "out",
    reason: "loan",
    amount: 2500,
    counterparty: "Rosa",
    note: "Para el pasaje",
    occurredAt: "2026-12-01T18:00:00-05:00",
    ...overrides,
  });
  const movements = await deviceFetch(token, "/v1/pos/cash-movements", {
    method: "POST",
    json: {
      cashMovements: [
        movement({}),
        movement({
          direction: "in",
          reason: "float",
          amount: 5000,
          counterparty: null,
          note: "Fuera de rango",
          occurredAt: "2026-12-02T08:00:00-05:00",
        }),
      ],
    },
  });
  expect((await movements.json<{ accepted: string[] }>()).accepted).toHaveLength(2);
  return { ...owner, token, notes, outOfRange, seller, movement };
}

describe("Excel exports", () => {
  it("exports the notes of a Lima date range, marks them and serves the file", async () => {
    const { client, tenantId, notes, outOfRange } = await setup();

    const { exportBatch } = await client.json<ExportBatchResponse>(
      "/v1/admin/exports",
      { method: "POST", json: { from: "2026-11-30", to: "2026-12-01" } },
      201,
    );
    expect(exportBatch).toMatchObject({
      status: "ready",
      noteCount: 2,
      fileName: "notas-2026-11-30_2026-12-01.xlsx",
      requestedByName: "Owner",
      filters: { from: "2026-11-30", to: "2026-12-01", onlyNotExported: true },
    });
    expect(await env.FILES.head(`tenants/${tenantId}/exports/${exportBatch.id}.xlsx`)).not.toBeNull();

    const exported = await client.json<SaleNotesResponse>("/v1/admin/sale-notes?exported=yes");
    expect(exported.saleNotes.map((n) => n.id).sort()).toEqual(notes.map((n) => n.id).sort());
    expect(exported.saleNotes.every((n) => n.exportedAt !== null)).toBe(true);
    const pending = await client.json<SaleNotesResponse>("/v1/admin/sale-notes?exported=no");
    expect(pending.saleNotes.map((n) => n.id)).toEqual([outOfRange.id]);

    const download = await client.fetch(`/v1/admin/exports/${exportBatch.id}/download`);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(download.headers.get("content-disposition")).toBe('attachment; filename="notas-2026-11-30_2026-12-01.xlsx"');
    const files = unzipSync(new Uint8Array(await download.arrayBuffer()));
    const read = (name: string) => strFromU8(files[name] ?? new Uint8Array());
    expect(read("xl/workbook.xml")).toMatch(/name="Notas".*name="Ítems".*name="Pagos".*name="Movimientos"/);
    // Only for businesses with several stores.
    expect(read("xl/workbook.xml")).not.toContain('name="Resumen"');

    const notesSheet = read("xl/worksheets/sheet1.xml");
    expect(notesSheet).toContain(">Vendedor<");
    expect(notesSheet).toContain(">NV01-00000001<");
    expect(notesSheet).toContain(">NV01-00000002<");
    expect(notesSheet).not.toContain(">NV01-00000003<");
    expect(notesSheet).toContain(">Juan Pérez<");
    expect(notesSheet).toContain(">DNI<");
    expect(notesSheet).toContain(">Emitida<");
    // Total 14.00 soles with the money style, issue date as a Lima Excel serial.
    expect(notesSheet).toContain('s="2"><v>14</v>');
    expect(notesSheet).toContain(`s="3"><v>${toLimaExcelSerial("2026-11-30T08:15:00-05:00")}</v>`);

    const itemsSheet = read("xl/worksheets/sheet2.xml");
    expect(itemsSheet).toContain(">Descripción<");
    expect(itemsSheet).toContain(">PVC pipe 1/2 in<");
    expect(itemsSheet).toContain("<v>1.5</v>");
    expect(itemsSheet).toContain(">Sí<");
    const paymentsSheet = read("xl/worksheets/sheet3.xml");
    expect(paymentsSheet).toContain(">Yape<");
    expect(paymentsSheet).toContain(">OP-123<");
    const movementsSheet = read("xl/worksheets/sheet4.xml");
    expect(movementsSheet).toContain(">Motivo<");
    expect(movementsSheet).toContain(">Salida<");
    expect(movementsSheet).toContain(">Préstamo<");
    expect(movementsSheet).toContain(">Rosa<");
    expect(movementsSheet).toContain(">Activo<");
    expect(movementsSheet).toContain(">Para el pasaje<");
    expect(movementsSheet).toContain('s="2"><v>25</v>');
    expect(movementsSheet).not.toContain(">Fuera de rango<");

    const { exports } = await client.json<ExportsResponse>("/v1/admin/exports");
    expect(exports.map((e) => e.id)).toEqual([exportBatch.id]);

    // Already exported notes are skipped by default; the range's cash movements still make a file.
    const again = await client.json<ExportBatchResponse>(
      "/v1/admin/exports",
      { method: "POST", json: { from: "2026-11-30", to: "2026-12-01" } },
      201,
    );
    expect(again.exportBatch.noteCount).toBe(0);
    const againFile = await client.fetch(`/v1/admin/exports/${again.exportBatch.id}/download`);
    const againFiles = unzipSync(new Uint8Array(await againFile.arrayBuffer()));
    expect(strFromU8(againFiles["xl/worksheets/sheet4.xml"] ?? new Uint8Array())).toContain(">Para el pasaje<");

    // Nothing at all in the range is still a 422.
    const empty = await client.fetch("/v1/admin/exports", {
      method: "POST",
      json: { from: "2026-01-01", to: "2026-01-02" },
    });
    expect(empty.status).toBe(422);
    expect(await empty.json()).toEqual({ error: expect.any(String) });
    const all = await client.json<ExportBatchResponse>(
      "/v1/admin/exports",
      { method: "POST", json: { from: "2026-11-30", to: "2026-12-02", onlyNotExported: false } },
      201,
    );
    expect(all.exportBatch.noteCount).toBe(3);
  });

  it("filters by seller and keeps exports private to the tenant", async () => {
    const a = await setup();
    const b = await createOnboardedOwner();
    const bySeller = await a.client.fetch("/v1/admin/exports", {
      method: "POST",
      json: { from: "2026-11-30", to: "2026-12-02", sellerId: "someone-else" },
    });
    expect(bySeller.status).toBe(422);

    // A movement recorded by the owner is left out of the seller's export.
    const byOwner = a.movement({ userId: a.userId, reason: "expense", counterparty: null, note: "Gasto del dueño" });
    await deviceFetch(a.token, "/v1/pos/cash-movements", { method: "POST", json: { cashMovements: [byOwner] } });

    const { exportBatch } = await a.client.json<ExportBatchResponse>(
      "/v1/admin/exports",
      { method: "POST", json: { from: "2026-11-30", to: "2026-12-02", sellerId: a.seller.id } },
      201,
    );
    expect(exportBatch.noteCount).toBe(3);
    const download = await a.client.fetch(`/v1/admin/exports/${exportBatch.id}/download`);
    const files = unzipSync(new Uint8Array(await download.arrayBuffer()));
    const movementsSheet = strFromU8(files["xl/worksheets/sheet4.xml"] ?? new Uint8Array());
    expect(movementsSheet).toContain(">Para el pasaje<");
    expect(movementsSheet).toContain(">Fuera de rango<");
    expect(movementsSheet).not.toContain(">Gasto del dueño<");
    expect((await b.client.fetch(`/v1/admin/exports/${exportBatch.id}/download`)).status).toBe(404);
    expect((await b.client.json<ExportsResponse>("/v1/admin/exports")).exports).toEqual([]);
  });

  it("never puts the same note in two concurrent exports", async () => {
    const { client } = await setup();
    const request = () =>
      client.fetch("/v1/admin/exports", { method: "POST", json: { from: "2026-11-30", to: "2026-12-02" } });
    const responses = await Promise.all([request(), request()]);
    const created = await Promise.all(
      responses.filter((r) => r.status === 201).map((r) => r.json<ExportBatchResponse>()),
    );
    expect(responses.every((r) => r.status === 201 || r.status === 422)).toBe(true);
    expect(created.reduce((sum, r) => sum + r.exportBatch.noteCount, 0)).toBe(3);

    const { saleNotes } = await client.json<SaleNotesResponse>("/v1/admin/sale-notes?exported=yes");
    expect(saleNotes).toHaveLength(3);
    const { exports } = await client.json<ExportsResponse>("/v1/admin/exports");
    expect(exports.map((e) => e.id).sort()).toEqual(created.map((r) => r.exportBatch.id).sort());
  });

  it("releases the claimed notes when the file cannot be stored", async () => {
    const { client, tenantId } = await setup();
    const userId = (await client.json<{ user: { id: string } }>("/v1/admin/me")).user.id;
    const brokenFiles = {
      put: async () => {
        throw new Error("R2 unavailable");
      },
    } as unknown as R2Bucket;
    await expect(
      createExport({ FILES: brokenFiles }, createDb(env.DB), tenantId, userId, {
        from: "2026-11-30",
        to: "2026-12-02",
        onlyNotExported: true,
      }),
    ).rejects.toThrow("R2 unavailable");

    const pending = await client.json<SaleNotesResponse>("/v1/admin/sale-notes?exported=no");
    expect(pending.saleNotes).toHaveLength(3);
    const { exports } = await client.json<ExportsResponse>("/v1/admin/exports");
    expect(exports.map((e) => e.status)).toEqual(["failed"]);
  });
});
