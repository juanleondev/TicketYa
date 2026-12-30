import { afterEach, expect, it, vi } from "vitest";
import { FakeProvider } from "../src/einvoicing/fake";
import { isOurToken, newToken } from "../src/lib/secrets";
import { createBranch } from "../src/services/branches";
import { createLink, LINK_TOKEN } from "../src/services/document-links";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { getPublicDocument, getPublicXml } from "../src/services/public-documents";
import { issueSalesDocument } from "../src/services/sales-documents";
import { dispatchJob } from "../src/services/sunat-sending";
import { createTenant, env, useDb, writeAs } from "./helpers";

const db = useDb();
afterEach(() => {
  vi.useRealTimers();
});
const isOurs = (token: string) => isOurToken(env, LINK_TOKEN, token);
const REFUSED = {
  status: 409,
  message: "Este comprobante no está disponible. Consulta con el negocio que te lo envió.",
};

async function setUp(key: Pick<typeof env, "ERP_SECRETS_KEY"> = env) {
  const { tenantId } = await createTenant(db);
  const as = <T>(run: Parameters<typeof writeAs<T>>[2]) => writeAs(db, tenantId, run);
  await as(addInitialIgvRate);
  const branchId = (await as((w) => createBranch(w, { name: "Centro", establishmentCode: "0000" }))).id;
  const payment = { condition: "cash" as const, payments: [{ method: "cash" as const }] };
  /** Issued with its link, before SUNAT knows about it. */
  const issue = async (scenario: string) => {
    const lines = [{ description: `Corte [sunat:${scenario}]`, quantity: "1", unitPrice: "118" }];
    const input = { branchId, type: "boleta" as const, customerId: null, currency: "PEN" as const, lines, payment };
    const { id } = (await as((w) => issueSalesDocument(w, input))).document;
    const token = await newToken(key, LINK_TOKEN);
    await as((w) => createLink(w, id, token, isOurs));
    return {
      token,
      again: (key: string) => as((w) => createLink(w, id, key, isOurs)),
      send: () => dispatchJob(db, env, { tenantId, documentId: id }, { provider: new FakeProvider() }),
    };
  };
  return { issue };
}

it("a link follows what SUNAT says of its document", async () => {
  const { issue } = await setUp();
  const [good, bad] = [await issue("accepted"), await issue("rejected")];
  expect(await getPublicDocument(db, good.token)).toMatchObject({ accepted: false, hash: null });
  await expect(getPublicXml(db, good.token)).rejects.toMatchObject({ status: 404 });
  await good.send();
  expect(await getPublicDocument(db, good.token)).toMatchObject({ accepted: true, hash: expect.any(String) });

  expect(await getPublicDocument(db, bad.token)).toMatchObject({ accepted: false });
  await bad.send();
  await expect(getPublicDocument(db, bad.token)).rejects.toMatchObject(REFUSED);
  await expect(getPublicXml(db, bad.token)).rejects.toMatchObject(REFUSED);
});

it("after the last day of SUNAT, only what it accepted is shown, also a year later", async () => {
  // Only the date: the database works with real timers.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-04T10:00:00-05:00") });
  const { issue } = await setUp();
  const [waiting, accepted] = [await issue("accepted"), await issue("accepted")];
  await accepted.send();
  vi.setSystemTime(new Date("2027-01-09T23:59:00-05:00"));
  expect(await getPublicDocument(db, waiting.token)).toMatchObject({ accepted: false });
  vi.setSystemTime(new Date("2028-01-10T00:00:00-05:00"));
  await expect(getPublicDocument(db, waiting.token)).rejects.toMatchObject(REFUSED);
  expect(await getPublicDocument(db, accepted.token)).toMatchObject({ accepted: true });
});

it("a link signed with a key that was changed makes way for another", async () => {
  const other = { ERP_SECRETS_KEY: Buffer.alloc(32, 7).toString("base64") };
  const { issue } = await setUp(other);
  const { token, again } = await issue("accepted");
  expect(await isOurs(token)).toBe(false);
  const next = await newToken(env, LINK_TOKEN);
  expect((await again(next)).token).toBe(next);
  expect(await getPublicDocument(db, next)).toMatchObject({ accepted: false });
  await expect(getPublicDocument(db, token)).rejects.toMatchObject({ status: 404 });
  await expect(again(await newToken(env, LINK_TOKEN))).rejects.toMatchObject({ status: 409 });
});
