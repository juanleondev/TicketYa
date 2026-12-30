import { env } from "cloudflare:workers";
import type {
  CashMovementInput,
  CashMovementsResponse,
  CashSummaryResponse,
  ExportBatchResponse,
  ExportsResponse,
  PaymentMethodsResponse,
  RegisterResponse,
  SaleNoteDetailResponse,
  SaleNoteInput,
  SaleNotesResponse,
  SellerResponse,
  StoreResponse,
} from "@ticketya/shared";
import { newId } from "@ticketya/shared";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { activateDevice, createOnboardedOwner, deviceFetch, signUp, TestClient } from "./helpers";

const DAY = "2026-12-01";
const RANGE = `from=${DAY}&to=${DAY}`;

/** Owner with "Tienda principal" (NV01) and "Norte" (NV02), each with notes and cash movements on `DAY`. */
async function setup() {
  const owner = await createOnboardedOwner();
  const { client, onboarding } = owner;
  const { store: north } = await client.json<StoreResponse>(
    "/v1/admin/stores",
    { method: "POST", json: { name: "Norte" } },
    201,
  );
  const { register } = await client.json<RegisterResponse>(
    "/v1/admin/registers",
    { method: "POST", json: { storeId: north.id, name: "Caja 1", series: "NV02" } },
    201,
  );
  const { seller } = await client.json<SellerResponse>(
    "/v1/admin/sellers",
    { method: "POST", json: { name: "Ana", pin: "1234" } },
    201,
  );
  const { paymentMethods } = await client.json<PaymentMethodsResponse>("/v1/admin/payment-methods");
  const cash = paymentMethods.find((m) => m.kind === "cash");
  if (!cash) throw new Error("No cash");

  const till = async (storeId: string, registerId: string, series: string) => {
    const token = await activateDevice(client, registerId);
    const push = async (path: string, json: object) => {
      const response = await deviceFetch(token, path, { method: "POST", json });
      expect((await response.json<{ rejected: unknown[] }>()).rejected).toEqual([]);
    };
    return {
      storeId,
      registerId,
      sell: async (number: number, amount: number) => {
        const note: SaleNoteInput = {
          id: newId(),
          storeId,
          registerId,
          series,
          number,
          sellerId: seller.id,
          customer: null,
          items: [{ id: newId(), productId: null, description: "Pipe", quantity: 1, unitPrice: amount, discount: 0 }],
          payments: [{ id: newId(), paymentMethodId: cash.id, amount, reference: null }],
          discount: 0,
          issuedAt: `${DAY}T10:00:00-05:00`,
        };
        await push("/v1/pos/sale-notes", { saleNotes: [note] });
        return note.id;
      },
      move: async (direction: "in" | "out", amount: number) => {
        const movement: CashMovementInput = {
          id: newId(),
          storeId,
          registerId,
          userId: seller.id,
          direction,
          reason: direction === "in" ? "float" : "expense",
          amount,
          occurredAt: `${DAY}T09:00:00-05:00`,
        };
        await push("/v1/pos/cash-movements", { cashMovements: [movement] });
        return movement.id;
      },
    };
  };
  const main = await till(onboarding.storeId, onboarding.registerId, "NV01");
  const second = await till(north.id, register.id, "NV02");
  const ids = {
    main: [await main.sell(1, 1000), await main.sell(2, 250)],
    north: [await second.sell(1, 4000), await second.sell(2, 700)],
    mainMove: await main.move("in", 5000),
    northMove: await second.move("out", 300),
  };
  const [, voided] = ids.north;
  await client.json(`/v1/admin/sale-notes/${voided}/void`, { method: "POST", json: { reason: "Error de precio" } });
  return { ...owner, north, main, second, ids };
}

const list = (client: TestClient, query = "") => client.json<SaleNotesResponse>(`/v1/admin/sale-notes?${query}`);

async function createExport(client: TestClient, json: object) {
  const { exportBatch } = await client.json<ExportBatchResponse>(
    "/v1/admin/exports",
    { method: "POST", json: { from: DAY, to: DAY, ...json } },
    201,
  );
  const response = await client.fetch(`/v1/admin/exports/${exportBatch.id}/download`);
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
  const read = (path: string) => strFromU8(files[path] ?? new Uint8Array());
  // Sheet name -> rows of cell texts.
  const names = [...read("xl/workbook.xml").matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1] ?? "");
  const sheets = Object.fromEntries(
    names.map((name, i) => [
      name,
      [...read(`xl/worksheets/sheet${i + 1}.xml`).matchAll(/<row [^>]*>(.*?)<\/row>/g)].map((row) =>
        [...(row[1] ?? "").matchAll(/<(?:t|v)(?: [^>]*)?>([^<]*)</g)].map((cell) => cell[1] ?? ""),
      ),
    ]),
  );
  return { exportBatch, sheets };
}

describe("filters and totals by store", () => {
  it("lists the notes of one store, with totals that leave voided notes out", async () => {
    const { client, onboarding, north, second, ids } = await setup();
    const mainTotal = {
      storeId: onboarding.storeId,
      storeName: "Tienda principal",
      issuedCount: 2,
      issuedTotal: 1250,
    };
    const northTotal = { storeId: north.id, storeName: "Norte", issuedCount: 1, issuedTotal: 4000 };

    const all = await list(client);
    expect(all.total).toBe(4);
    expect(all.storeTotals).toEqual([northTotal, mainTotal]);
    // The totals are those of every page.
    const page = await list(client, "pageSize=1&page=2");
    expect(page.saleNotes).toHaveLength(1);
    expect(page.storeTotals).toEqual([northTotal, mainTotal]);

    const onlyMain = await list(client, `storeId=${onboarding.storeId}`);
    expect(onlyMain.saleNotes.map((n) => n.id).sort()).toEqual([...ids.main].sort());
    expect(onlyMain.storeTotals).toEqual([mainTotal]);
    const onlyNorth = await list(client, `storeId=${north.id}`);
    expect(onlyNorth.saleNotes.map((n) => n.id).sort()).toEqual([...ids.north].sort());
    expect(onlyNorth.saleNotes.every((n) => n.storeName === "Norte")).toBe(true);
    expect(onlyNorth.storeTotals).toEqual([northTotal]);
    const voided = await list(client, `storeId=${north.id}&status=voided`);
    expect(voided.storeTotals).toEqual([{ ...northTotal, issuedCount: 0, issuedTotal: 0 }]);

    // A register of another store matches nothing.
    const crossed = await list(client, `storeId=${onboarding.storeId}&registerId=${second.registerId}`);
    expect(crossed).toMatchObject({ total: 0, saleNotes: [], storeTotals: [] });

    const { saleNote } = await client.json<SaleNoteDetailResponse>(`/v1/admin/sale-notes/${ids.north[0]}`);
    expect(saleNote).toMatchObject({ storeId: north.id, storeName: "Norte" });
  });

  it("keeps the cash of two stores apart, with registers of the same name", async () => {
    const { client, onboarding, north, second, ids } = await setup();
    const movements = (query: string) =>
      client.json<CashMovementsResponse>(`/v1/admin/cash-movements?${RANGE}&${query}`);
    const summary = (query = "") =>
      client.json<CashSummaryResponse>(`/v1/admin/cash-movements/summary?${RANGE}&${query}`);

    expect((await movements("")).total).toBe(2);
    const northMoves = await movements(`storeId=${north.id}`);
    expect(northMoves.total).toBe(1);
    expect(northMoves.cashMovements).toMatchObject([{ id: ids.northMove, storeName: "Norte" }]);
    expect((await movements(`storeId=${onboarding.storeId}`)).cashMovements.map((m) => m.id)).toEqual([ids.mainMove]);

    const northRow = {
      storeId: north.id,
      storeName: "Norte",
      registerName: "Caja 1",
      cashSales: 4000,
      cashIn: 0,
      cashOut: 300,
      expected: 3700,
    };
    const mainRow = {
      storeId: onboarding.storeId,
      storeName: "Tienda principal",
      registerName: "Caja 1",
      cashSales: 1250,
      cashIn: 5000,
      cashOut: 0,
      expected: 6250,
    };
    expect((await summary()).rows).toMatchObject([northRow, mainRow]);
    expect((await summary(`storeId=${north.id}`)).rows).toMatchObject([northRow]);
    expect((await summary(`storeId=${onboarding.storeId}`)).rows).toMatchObject([mainRow]);
    expect((await summary(`storeId=${onboarding.storeId}&registerId=${second.registerId}`)).rows).toEqual([]);
  });

  it("exports one store without touching the other's notes, then the rest with the total of all", async () => {
    const { client, onboarding, north } = await setup();
    const { exportBatch, sheets } = await createExport(client, { storeId: north.id });
    expect(exportBatch).toMatchObject({ noteCount: 2, filters: { storeId: north.id } });
    expect(sheets.Notas?.slice(1).map((row) => row[0])).toEqual(["NV02-00000001", "NV02-00000002"]);
    for (const name of ["Ítems", "Pagos", "Movimientos"]) {
      const rows = sheets[name]?.slice(1) ?? [];
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.at(-1) === "Norte")).toBe(true);
    }
    expect(sheets.Resumen?.slice(1)).toEqual([["Norte", "1", "40", "1", "0", "3"]]);

    const pending = await list(client, "exported=no");
    expect(pending.saleNotes.every((n) => n.storeId === onboarding.storeId)).toBe(true);
    expect(pending.total).toBe(2);
    // Repeating it finds nothing new to hand over: only the movements, which are never marked.
    const again = await createExport(client, { storeId: north.id });
    expect(again.exportBatch.noteCount).toBe(0);

    const all = await createExport(client, { onlyNotExported: false });
    expect(all.exportBatch).toMatchObject({ noteCount: 4, filters: { storeId: null } });
    expect(all.sheets.Resumen?.slice(1)).toEqual([
      ["Norte", "1", "40", "1", "0", "3"],
      ["Tienda principal", "2", "12.5", "0", "50", "0"],
      ["Todas las tiendas", "3", "52.5", "1", "50", "3"],
    ]);
    const { exports } = await client.json<ExportsResponse>("/v1/admin/exports");
    expect(exports.map((e) => e.filters.storeId)).toEqual([null, north.id, north.id]);
  });

  it("tells a deactivated store from a new one with its name", async () => {
    const { client, onboarding, north } = await setup();
    const mainRegister = `/v1/admin/registers/${onboarding.registerId}`;
    await client.json(mainRegister, { method: "PATCH", json: { active: false } });
    await client.json(`/v1/admin/stores/${onboarding.storeId}`, { method: "PATCH", json: { active: false } });
    await client.json(`/v1/admin/stores/${north.id}`, { method: "PATCH", json: { name: "Tienda principal" } });

    const names = ["Tienda principal", "Tienda principal (desactivada)"];
    expect((await list(client)).storeTotals.map((t) => [t.storeName, t.issuedTotal])).toEqual([
      [names[0], 4000],
      [names[1], 1250],
    ]);
    const { rows } = await client.json<CashSummaryResponse>(`/v1/admin/cash-movements/summary?${RANGE}`);
    expect(rows.map((row) => row.storeName)).toEqual(names);
    const { sheets } = await createExport(client, {});
    expect(sheets.Resumen?.slice(1).map((row) => row[0])).toEqual([...names, "Todas las tiendas"]);
  });

  it("matches nothing with the store of another tenant", async () => {
    const { client } = await createOnboardedOwner();
    const other = await setup();
    // Another tenant's store matches nothing, neither here nor in the lists.
    const storeId = other.north.id;
    expect(await list(client, `storeId=${storeId}`)).toMatchObject({ total: 0, saleNotes: [], storeTotals: [] });
    expect(await client.json<CashMovementsResponse>(`/v1/admin/cash-movements?storeId=${storeId}`)).toMatchObject({
      total: 0,
    });
    expect(
      await client.json<CashSummaryResponse>(`/v1/admin/cash-movements/summary?${RANGE}&storeId=${storeId}`),
    ).toEqual({ rows: [] });
    const body = { from: DAY, to: DAY, storeId };
    expect((await client.fetch("/v1/admin/exports", { method: "POST", json: body })).status).toBe(422);
    expect((await list(other.client, "exported=yes")).total).toBe(0);
  });

  it("validates the store filter and needs an admin session", async () => {
    const { client, tenantId } = await createOnboardedOwner();
    const member = await signUp("Seller");
    await env.DB.prepare(
      "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
    )
      .bind(crypto.randomUUID(), tenantId, member.userId, Date.now())
      .run();
    await member.client.json("/auth/organization/set-active", { method: "POST", json: { organizationId: tenantId } });
    const paths = ["/v1/admin/sale-notes?", "/v1/admin/cash-movements?", `/v1/admin/cash-movements/summary?${RANGE}&`];
    for (const path of paths) {
      expect((await client.fetch(`${path}storeId=`)).status).toBe(400);
      expect((await new TestClient().fetch(`${path}storeId=x`)).status).toBe(401);
      expect((await member.client.fetch(`${path}storeId=x`)).status).toBe(403);
    }
    const json = { from: DAY, to: DAY, storeId: "" };
    expect((await client.fetch("/v1/admin/exports", { method: "POST", json })).status).toBe(400);
    expect((await new TestClient().fetch("/v1/admin/exports", { method: "POST", json })).status).toBe(401);
  });
});
