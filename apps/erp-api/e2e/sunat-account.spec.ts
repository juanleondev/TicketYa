import { randomUUID } from "node:crypto";
import { newOpensslPfx, newPfx } from "../test/einvoicing/certificates";
import { RUC } from "../test/einvoicing/samples";
import { createCompany, errorOf, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/sunat-account";
const PASSWORD = "clave-ñ-pfx";
const pfx = Buffer.from(newOpensslPfx(PASSWORD)).toString("base64");
const certificate = { data: pfx, password: PASSWORD };
const sol = { user: "USUARIO1", password: "clave & <sol>" };
const guides = { clientId: "11111111-2222-3333-4444-555555555555", clientSecret: "secreto+/==" };

type NewClient = Parameters<typeof createCompany>[0];
async function newBusiness(newClient: NewClient) {
  const business = await createCompany(newClient);
  expect((await business.owner.patch("/api/v1/company", { data: { ruc: RUC } })).status()).toBe(200);
  return business;
}

test("the owner saves, reads, changes and deletes it, and never gets a secret back", async ({ newClient }) => {
  const { owner } = await newBusiness(newClient);
  expect(await errorOf(await owner.get(PATH))).toEqual([404, "Todavía no registras tu certificado ni tu usuario SOL."]);

  const saved = await owner.put(PATH, { data: { certificate, sol } });
  expect(saved.status()).toBe(200);
  const body = await saved.json();
  expect(body).toEqual({
    sunatAccount: {
      solUser: "USUARIO1",
      certificate: { validFrom: expect.any(String), validTo: expect.any(String), namesRuc: true },
      guides: null,
      problem: null,
    },
  });
  expect(await (await owner.get(PATH)).json()).toEqual(body);

  const changed = await owner.put(PATH, { data: { sol: { user: "USUARIO2", password: "otra" } } });
  expect(await changed.json()).toEqual({ sunatAccount: { ...body.sunatAccount, solUser: "USUARIO2" } });
  const renewed = { data: Buffer.from(newPfx("x")).toString("base64"), password: "x" };
  const { sunatAccount } = await (await owner.put(PATH, { data: { certificate: renewed } })).json();
  expect(sunatAccount).toMatchObject({ solUser: "USUARIO2", certificate: { validTo: "2036-01-01T00:00:00.000Z" } });

  const withGuides = await (await owner.put(PATH, { data: { guides } })).json();
  expect(withGuides).toEqual({ sunatAccount: { ...sunatAccount, guides: { clientId: guides.clientId } } });
  expect(await (await owner.get(PATH)).json()).toEqual(withGuides);
  expect(await (await owner.put(PATH, { data: { sol } })).json()).toMatchObject({
    sunatAccount: { solUser: "USUARIO1", guides: { clientId: guides.clientId } },
  });

  const log = await (await owner.get("/api/v1/audit-log")).text();
  expect(log).toContain("sunat_account.updated");
  for (const secret of [sol.password, "clave & ", PASSWORD, "otra", guides.clientSecret, pfx.slice(0, 40)])
    expect(log).not.toContain(secret);

  expect((await owner.delete(PATH)).status()).toBe(200);
  expect((await owner.get(PATH)).status()).toBe(404);
  expect((await owner.delete(PATH)).status()).toBe(404);
  // It does not come back in parts.
  expect(await errorOf(await owner.put(PATH, { data: { sol } }))).toEqual([
    400,
    "Registra tu certificado y tu usuario SOL.",
  ]);
  expect((await owner.put(PATH, { data: { certificate, sol } })).status()).toBe(200);
});

test("says what is wrong with the file", async ({ newClient }) => {
  const { owner } = await newBusiness(newClient);
  const file = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
  const cases: [object, string][] = [
    [{ ...certificate, password: "otra" }, "La contraseña no abre el certificado."],
    [
      { ...certificate, data: file(Buffer.from("hola")) },
      "El archivo no es un certificado válido. Debe ser .pfx o .p12.",
    ],
    [
      { data: file(newPfx("x", { key: "missing" })), password: "x" },
      "El archivo no trae la clave privada del certificado.",
    ],
    [{ ...certificate, data: "no es base64" }, 'Dato inválido en "certificate.data".'],
    [{ ...certificate, data: file(Buffer.alloc(70_000)) }, 'Dato inválido en "certificate.data".'],
  ];
  for (const [bad, error] of cases) {
    expect(await errorOf(await owner.put(PATH, { data: { certificate: bad, sol } }))).toEqual([400, error]);
  }
  expect((await owner.get(PATH)).status()).toBe(404);
});

test("rejects invalid data", async ({ newClient }) => {
  const { owner } = await newBusiness(newClient);
  for (const data of [
    {},
    { certificate },
    { sol },
    { guides },
    { certificate, sol, guides: { clientId: "../../otro/ruta", clientSecret: "x" } },
    { certificate, sol, guides: { clientId: guides.clientId, clientSecret: " " } },
    { certificate, sol, guides: { clientId: guides.clientId } },
    { certificate, sol: { user: "MAL USUARIO", password: "x" } },
    { certificate, sol: { user: "USUARIO1", password: "" } },
    { certificate, sol: { user: "USUARIO1", password: "con\nsalto" } },
    { certificate, sol: { user: `${RUC}USUARIO1`, password: "x" } },
    { certificate, sol, other: 1 },
  ]) {
    expect((await owner.put(PATH, { data })).status()).toBe(400);
  }
});

test("refuses the certificate of another RUC", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  expect(await errorOf(await owner.put(PATH, { data: { certificate, sol } }))).toEqual([
    400,
    "El certificado es de otro RUC.",
  ]);
});

test("warns when the RUC of the company changes afterwards", async ({ newClient }) => {
  const { owner } = await newBusiness(newClient);
  await owner.put(PATH, { data: { certificate, sol } });
  await owner.patch("/api/v1/company", { data: { ruc: "20999999991" } });
  expect((await (await owner.get(PATH)).json()).sunatAccount.problem).toBe("ruc_changed");
});

test("only the owner enters, and only to theirs", async ({ newClient, request }) => {
  const { tenantId, owner } = await newBusiness(newClient);
  await owner.put(PATH, { data: { certificate, sol } });
  for (const role of ["sales", "warehouse", "accountant"] as const) {
    const client = await newClient(tenantId, role);
    expect((await client.get(PATH)).status()).toBe(403);
    expect((await client.put(PATH, { data: { sol } })).status()).toBe(403);
    expect((await client.delete(PATH)).status()).toBe(403);
  }
  expect((await request.get(PATH)).status()).toBe(401);
  const stranger = (await newBusiness(newClient)).owner;
  expect((await stranger.get(PATH)).status()).toBe(404);
  expect((await stranger.delete(PATH)).status()).toBe(404);
  const nobody = await newClient(newTenantId(), "owner");
  expect((await nobody.put(PATH, { data: { certificate, sol } })).status()).toBe(404);
  expect((await owner.get(PATH)).status()).toBe(200);
});

test("changes that arrive together leave one account, and a repeated request changes nothing", async ({
  newClient,
}) => {
  const { owner } = await newBusiness(newClient);
  await owner.put(PATH, { data: { certificate, sol } });
  const users = ["UNO1", "DOS2", "TRES3"];
  const all = await Promise.all(users.map((user) => owner.put(PATH, { data: { sol: { user, password: "x" } } })));
  expect(all.map((response) => response.status())).toEqual([200, 200, 200]);
  expect(users).toContain((await (await owner.get(PATH)).json()).sunatAccount.solUser);

  const headers = { "Idempotency-Key": randomUUID() };
  const data = { sol: { user: "FINAL1", password: "x" } };
  const first = await owner.put(PATH, { headers, data });
  const again = await owner.put(PATH, { headers, data });
  expect(again.headers()["idempotency-replayed"]).toBe("true");
  expect(await again.json()).toEqual(await first.json());
});
