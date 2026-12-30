import { X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseRequest } from "../../src/einvoicing/provider";
import { issueRequestSchema, voidRequestSchema } from "../../src/einvoicing/request";
import { InvalidCertificateError, readCertificate } from "../../src/einvoicing/sunat/certificate";
import { sign } from "../../src/einvoicing/sunat/sign";
import { buildDocument, buildVoid } from "../../src/einvoicing/sunat/ubl";
import { newOpensslPfx, newPfx } from "./certificates";
import { boleta, creditNote, drill, factura, fullFactura, RUC, voidBoletas, voidFacturas } from "./samples";
import { hasValidSignature } from "./verify";

const PASSWORD = "contraseña-Ñ1";
const certificate = readCertificate(newPfx(PASSWORD), PASSWORD);

describe("certificate", () => {
  it.each(["aes256", "3des"] as const)("opens a file encrypted with %s", (algorithm) => {
    const { privateKey, certificate: der, ...rest } = readCertificate(newPfx(PASSWORD, { algorithm }), PASSWORD);
    const x509 = new X509Certificate(der);
    expect(rest).toEqual({
      validFrom: new Date("2026-01-01T00:00:00Z"),
      validTo: new Date("2036-01-01T00:00:00Z"),
      rucs: [RUC],
    });
    expect(x509.subject).toContain("Ñandú & Hijos");
    // The bytes are the original ones: its own signature still holds.
    expect(x509.verify(x509.publicKey)).toBe(true);
    expect(privateKey.length).toBeGreaterThan(1000);
  });

  it("opens a file made by OpenSSL, whose issuer signs with ECDSA", async () => {
    const own = readCertificate(newOpensslPfx(PASSWORD), PASSWORD);
    expect(own.rucs).toEqual([RUC]);
    const unsigned = buildDocument(parseRequest(issueRequestSchema, factura()));
    expect(hasValidSignature((await sign(unsigned, own)).xml)).toBe(true);
  });

  it("takes the current certificate when the file also brings the expired one", () => {
    const { validTo } = readCertificate(newPfx(PASSWORD, { renewed: true }), PASSWORD);
    expect(validTo).toEqual(new Date("2036-01-01T00:00:00Z"));
  });

  it("refuses at once a file that would keep the Worker busy", () => {
    const slow = newOpensslPfx(PASSWORD, 1_000_000);
    const start = performance.now();
    expect(() => readCertificate(slow, PASSWORD)).toThrow(new InvalidCertificateError("file"));
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it.each([
    ["password", newPfx(PASSWORD), "otra"],
    ["file", new TextEncoder().encode("no es un certificado"), PASSWORD],
    ["file", newPfx(PASSWORD).slice(0, 500), PASSWORD],
    ["key", newPfx(PASSWORD, { key: "missing" }), PASSWORD],
    ["key", newPfx(PASSWORD, { key: "other" }), PASSWORD],
  ] as const)("says that the %s is wrong", (reason, pfx, password) => {
    expect(() => readCertificate(pfx, password)).toThrow(new InvalidCertificateError(reason));
  });
});

describe("signature", () => {
  const document = (request: Parameters<typeof factura>[0]) =>
    buildDocument(parseRequest(issueRequestSchema, factura(request)));

  it.each([
    ["factura", buildDocument(parseRequest(issueRequestSchema, fullFactura()))],
    ["boleta", buildDocument(parseRequest(issueRequestSchema, boleta()))],
    ["credit note", buildDocument(parseRequest(issueRequestSchema, creditNote()))],
    ["void of facturas", buildVoid(parseRequest(voidRequestSchema, voidFacturas()))],
    ["void of boletas", buildVoid(parseRequest(voidRequestSchema, voidBoletas()))],
  ])("signs a %s that others can verify", async (_, unsigned) => {
    const { xml, hash, fileName } = await sign(unsigned, certificate);
    expect(hasValidSignature(xml)).toBe(true);
    expect(fileName).toBe(unsigned.fileName);
    expect(xml).toContain(`<ds:DigestValue>${hash}</ds:DigestValue>`);
    expect(hasValidSignature(xml.replace("EMPRESA DE PRUEBA", "OTRA EMPRESA"))).toBe(false);
  });

  it("holds with any text", async () => {
    const description = `Ñandú "1/2" <&> ' ]]> 日本 🔩 <ext:ExtensionContent></ext:ExtensionContent>`;
    expect(hasValidSignature((await sign(document({ lines: [{ ...drill, description }] }), certificate)).xml)).toBe(
      true,
    );
  });

  it("gives the same file for the same data", async () => {
    expect(await sign(document({}), certificate)).toEqual(await sign(document({}), certificate));
  });
});
