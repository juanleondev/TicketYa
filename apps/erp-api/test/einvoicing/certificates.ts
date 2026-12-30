import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import forge from "node-forge";
import { RUC } from "./samples";

type Options = {
  algorithm?: "aes256" | "3des";
  /** Leaves out the key, or brings one that is not the certificate's. */
  key?: "missing" | "other";
  /** Brings an expired certificate of the same key, before the current one. */
  renewed?: boolean;
  years?: [number, number];
  /** Where the RUC goes. */
  unit?: string;
};

const newKey = () =>
  forge.pki.privateKeyFromPem(
    generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    }).privateKey,
  );

function newCertificate(
  key: forge.pki.rsa.PrivateKey,
  name: string,
  serial: string,
  [from, to] = [2026, 2036],
  unit = `AGENTE DE PRUEBA ${RUC}`,
): forge.pki.Certificate {
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = forge.pki.setRsaPublicKey(key.n, key.e);
  certificate.serialNumber = serial;
  certificate.validity.notBefore = new Date(`${from}-01-01T00:00:00Z`);
  certificate.validity.notAfter = new Date(`${to}-01-01T00:00:00Z`);
  const subject = [
    // biome-ignore lint/suspicious/noExplicitAny: the types of node-forge lack this one.
    { name: "commonName", value: name, valueTagClass: forge.asn1.Type.UTF8 as any },
    { shortName: "OU", value: unit },
  ];
  certificate.setSubject(subject);
  certificate.setIssuer(subject);
  certificate.sign(key, forge.md.sha256.create());
  return certificate;
}

/** A self-signed certificate made on the spot, like a real file: with its issuer's certificate too. */
export function newPfx(
  password: string,
  { algorithm = "aes256", key: keyOption, renewed, years, unit }: Options = {},
): Uint8Array<ArrayBuffer> {
  const key = newKey();
  const chain = [
    newCertificate(newKey(), "Emisor de prueba", "02"),
    ...(renewed ? [newCertificate(key, "Ñandú & Hijos", "03", [2022, 2024])] : []),
    newCertificate(key, "Ñandú & Hijos", "01", years, unit),
  ];
  const bagged = keyOption === "other" ? newKey() : keyOption === "missing" ? null : key;
  const asn1 = forge.pkcs12.toPkcs12Asn1(bagged as forge.pki.rsa.PrivateKey, chain, password, { algorithm });
  return new Uint8Array(Buffer.from(forge.asn1.toDer(asn1).getBytes(), "latin1"));
}

/** The same made by OpenSSL, with an issuer that signs with ECDSA. node-forge reads its own files even where it is wrong. */
export function newOpensslPfx(password: string, iterations = 2048): Uint8Array<ArrayBuffer> {
  const directory = mkdtempSync(join(tmpdir(), "pfx-"));
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: directory, stdio: "pipe" });
  try {
    openssl("ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "issuer.key");
    openssl("req", "-x509", "-new", "-key", "issuer.key", "-subj", "/CN=Emisor", "-days", "9", "-out", "issuer.pem");
    openssl("genrsa", "-out", "own.key", "2048");
    openssl("req", "-new", "-key", "own.key", "-subj", `/CN=Empresa/OU=${RUC}`, "-out", "own.csr");
    const issuer = ["-CA", "issuer.pem", "-CAkey", "issuer.key", "-set_serial", "7"];
    openssl("x509", "-req", "-in", "own.csr", ...issuer, "-days", "9", "-out", "own.pem");
    const file = ["-inkey", "own.key", "-in", "own.pem", "-certfile", "issuer.pem", "-out", "own.pfx"];
    openssl("pkcs12", "-export", ...file, "-passout", `pass:${password}`, "-iter", String(iterations));
    return new Uint8Array(readFileSync(join(directory, "own.pfx")));
  } finally {
    rmSync(directory, { recursive: true });
  }
}
