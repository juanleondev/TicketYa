import { generateKeyPairSync } from "node:crypto";
import forge from "node-forge";
import { RUC } from "./samples";

type Options = {
  algorithm?: "aes256" | "3des";
  /** Leaves out the key, or brings one that is not the certificate's. */
  key?: "missing" | "other";
};

const newKey = () =>
  forge.pki.privateKeyFromPem(
    generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    }).privateKey,
  );

function newCertificate(key: forge.pki.rsa.PrivateKey, name: string, serial: string): forge.pki.Certificate {
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = forge.pki.setRsaPublicKey(key.n, key.e);
  certificate.serialNumber = serial;
  certificate.validity.notBefore = new Date("2026-01-01T00:00:00Z");
  certificate.validity.notAfter = new Date("2036-01-01T00:00:00Z");
  const subject = [
    // biome-ignore lint/suspicious/noExplicitAny: the types of node-forge lack this one.
    { name: "commonName", value: name, valueTagClass: forge.asn1.Type.UTF8 as any },
    { shortName: "OU", value: `AGENTE DE PRUEBA ${RUC}` },
  ];
  certificate.setSubject(subject);
  certificate.setIssuer(subject);
  certificate.sign(key, forge.md.sha256.create());
  return certificate;
}

/** A self-signed certificate made on the spot, like a real file: with its issuer's certificate too. */
export function newPfx(
  password: string,
  { algorithm = "aes256", key: keyOption }: Options = {},
): Uint8Array<ArrayBuffer> {
  const key = newKey();
  const chain = [newCertificate(newKey(), "Emisor de prueba", "02"), newCertificate(key, "Ñandú & Hijos", "01")];
  const bagged = keyOption === "other" ? newKey() : keyOption === "missing" ? null : key;
  const asn1 = forge.pkcs12.toPkcs12Asn1(bagged as forge.pki.rsa.PrivateKey, chain, password, { algorithm });
  return new Uint8Array(Buffer.from(forge.asn1.toDer(asn1).getBytes(), "latin1"));
}
