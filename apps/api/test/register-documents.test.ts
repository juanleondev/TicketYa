import { env } from "cloudflare:workers";
import { samples } from "@ticketya/contracts/samples";
import { createDb } from "@ticketya/db";
import {
  newId,
  type PosBootstrapResponse,
  type PosSaleNotesResponse,
  posDocumentsResponseSchema,
} from "@ticketya/shared";
import { expect, it } from "vitest";
import { saveDocumentStatuses } from "../src/services/sale-documents";
import { activateDevice, createOnboardedOwner, deviceFetch } from "./helpers";

const db = createDb(env.DB);

/** A register that sells, and asks how its documents are going. */
async function setup() {
  const { client, tenantId, onboarding, userId } = await createOnboardedOwner();
  const open = async (registerId: string) => {
    const token = await activateDevice(client, registerId);
    const bootstrap = (await (await deviceFetch(token, "/v1/pos/bootstrap")).json()) as PosBootstrapResponse;
    let number = 0;
    const sell = async () => {
      const note = {
        ...{ id: newId(), storeId: bootstrap.store.id, registerId, series: bootstrap.register.series },
        ...{ number: ++number, sellerId: userId, requestedDocument: "boleta" },
        items: [{ id: newId(), productId: null, description: "Martillo", quantity: 1, unitPrice: 750, discount: 0 }],
        payments: [{ id: newId(), paymentMethodId: bootstrap.paymentMethods[0]?.id, amount: 750 }],
        issuedAt: new Date().toISOString(),
      };
      const response = await deviceFetch(token, "/v1/pos/sale-notes", { method: "POST", json: { saleNotes: [note] } });
      expect(((await response.json()) as PosSaleNotesResponse).accepted).toEqual([note.id]);
      return note.id;
    };
    const ask = async (json: unknown, device = token) => {
      const response = await deviceFetch(device, "/v1/pos/documents", { method: "POST", json });
      return { status: response.status, body: await response.json() };
    };
    const documentsOf = async (...saleNoteIds: string[]) => {
      const { status, body } = await ask({ saleNoteIds });
      expect(status).toBe(200);
      return posDocumentsResponseSchema.parse(body).documents;
    };
    return { sell, ask, documentsOf };
  };
  const report = (saleNoteId: string, sample: { data: object }) =>
    saveDocumentStatuses(db, tenantId, [
      { ...samples.documentAccepted, id: newId(), tenantId, data: { ...sample.data, saleNoteId } },
    ]);
  return {
    client,
    registerId: onboarding.registerId,
    bootstrapStore: onboarding.storeId,
    main: await open(onboarding.registerId),
    open,
    report,
  };
}

it("says how the document of each sale is going, and which sales are void", async () => {
  const { client, main, report } = await setup();
  const [asked, accepted, voided] = [await main.sell(), await main.sell(), await main.sell()];
  await report(accepted, samples.documentAccepted);
  await report(voided, samples.documentVoided);
  await client.json(`/v1/admin/sale-notes/${voided}/void`, { method: "POST", json: { reason: "Error de prueba" } });
  const { type, series, number } = samples.documentAccepted.data.document;
  const documents = await main.documentsOf(asked, accepted, voided);
  expect(documents).toHaveLength(3);
  expect(documents).toEqual(
    expect.arrayContaining([
      { saleNoteId: asked, voided: false, document: null },
      {
        ...{ saleNoteId: accepted, voided: false },
        document: {
          type,
          series,
          number,
          state: "accepted",
          reason: null,
          void: null,
          voidReason: null,
          creditNotes: [],
        },
      },
      { saleNoteId: voided, voided: true, document: expect.objectContaining({ state: "voided", void: "accepted" }) },
    ]),
  );
});

it("leaves out the sales of another register, of another business, and those it does not have", async () => {
  const [mine, other] = [await setup(), await setup()];
  const { register } = await mine.client.json<{ register: { id: string } }>(
    "/v1/admin/registers",
    { method: "POST", json: { name: "Caja 2", series: "NV02", storeId: mine.bootstrapStore } },
    201,
  );
  const second = await mine.open(register.id);
  const [own, next, foreign] = [await mine.main.sell(), await second.sell(), await other.main.sell()];
  const wanted = [own, next, foreign, ...Array.from({ length: 97 }, newId)];
  expect((await mine.main.documentsOf(...wanted)).map(({ saleNoteId }) => saleNoteId)).toEqual([own]);
  expect((await second.documentsOf(...wanted)).map(({ saleNoteId }) => saleNoteId)).toEqual([next]);
});

it("needs a register and a list that makes sense", async () => {
  const { client, registerId, main } = await setup();
  const id = await main.sell();
  for (const json of [
    {},
    { saleNoteIds: [] },
    { saleNoteIds: ["x"] },
    { saleNoteIds: Array.from({ length: 101 }, newId) },
    { saleNoteIds: [id], tenantId: "x" },
  ]) {
    expect((await main.ask(json)).status).toBe(400);
  }
  expect((await main.ask({ saleNoteIds: [id] }, "wrong")).status).toBe(401);
  // A deactivated one still shows its history.
  await client.json(`/v1/admin/registers/${registerId}`, { method: "PATCH", json: { active: false } });
  expect(await main.documentsOf(id)).toEqual([{ saleNoteId: id, voided: false, document: null }]);
});
