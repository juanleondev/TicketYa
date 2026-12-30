import { expect, test } from "@playwright/test";
import { newOpensslPfx, newPfx } from "../../test/einvoicing/certificates";
import { boleta, creditNote, factura, fullFactura } from "../../test/einvoicing/samples";
import { hasValidSignature } from "../../test/einvoicing/verify";
import type { SignBody } from "./worker";

// Certificates and signatures inside workerd, which is not Node. There is no endpoint for this yet.
const PASSWORD = "contraseña-Ñ1";
const pfx = Buffer.from(newOpensslPfx(PASSWORD)).toString("base64");

test.describe("SUNAT signature in workerd", () => {
  const url = () => `${test.info().config.metadata.sunatUrl}/sign`;
  const body = (changes: Partial<SignBody> = {}): SignBody => ({
    pfx,
    password: PASSWORD,
    request: factura(),
    ...changes,
  });

  for (const document of [factura(), fullFactura(), boleta(), creditNote()]) {
    test(`signs ${document.type} ${document.series}-${document.number}`, async ({ request }) => {
      const response = await request.post(url(), { data: body({ request: document }) });
      expect(response.status()).toBe(200);
      const { xml } = await response.json();
      expect(hasValidSignature(xml)).toBe(true);
      expect(hasValidSignature(xml.replace("EMPRESA DE PRUEBA", "OTRA EMPRESA"))).toBe(false);
    });
  }

  test("opens files with the older encryption", async ({ request }) => {
    const old = Buffer.from(newPfx(PASSWORD, { algorithm: "3des" })).toString("base64");
    expect((await request.post(url(), { data: body({ pfx: old }) })).status()).toBe(200);
  });

  test("says what is wrong without repeating any secret", async ({ request }) => {
    const wrongPassword = await request.post(url(), { data: body({ password: "secreta" }) });
    expect([wrongPassword.status(), await wrongPassword.json()]).toEqual([400, { error: "password" }]);
    const wrongFile = await request.post(url(), { data: body({ pfx: "AAAA" }) });
    expect([wrongFile.status(), await wrongFile.json()]).toEqual([400, { error: "file" }]);
    const wrongData = await request.post(url(), { data: body({ request: factura({ customer: null }) }) });
    expect([wrongData.status(), await wrongData.json()]).toEqual([
      400,
      { error: [{ path: "customer", message: "Needs a RUC" }] },
    ]);
  });
});
