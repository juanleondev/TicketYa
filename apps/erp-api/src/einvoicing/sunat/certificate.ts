import { Buffer } from "node:buffer";
import { pbkdf2Sync } from "node:crypto";
import forge from "node-forge";

/**
 * The company's certificate, ready to sign. `privateKey` is as secret as the original file: store it
 * encrypted, and never write it to a log, an error or an answer of the API.
 */
export type SigningCertificate = {
  /** PKCS#8, DER. */
  privateKey: Uint8Array<ArrayBuffer>;
  /** X.509, DER. */
  certificate: Uint8Array<ArrayBuffer>;
  validFrom: Date;
  validTo: Date;
  /** RUC numbers in the subject. SUNAT asks for the company's to be there. */
  rucs: string[];
};

/** `password`: it does not open the file. `file`: not a PFX. `key`: no RSA key with its certificate. */
export class InvalidCertificateError extends Error {
  override name = "InvalidCertificateError";
  constructor(readonly reason: "password" | "file" | "key") {
    // Without the original error, which could carry parts of the file.
    super(`Invalid certificate file: ${reason}`);
  }
}

/**
 * Opens a PFX/P12 file. It is slow (its password is hashed thousands of times): do it once, when it is
 * uploaded. If the file brings several certificates with their key, it takes the one valid today that ends last.
 */
export function readCertificate(pfx: Uint8Array, password: string): SigningCertificate {
  const p12 = open(pfx, password);
  const bags = (type: string) => p12.getBags({ bagType: type })[type] ?? [];
  const { pkcs8ShroudedKeyBag, keyBag, certBag } = forge.pki.oids as Record<string, string>;
  const keys = [...bags(pkcs8ShroudedKeyBag ?? ""), ...bags(keyBag ?? "")].flatMap(({ key }) => key ?? []);
  // The file often brings the certificates of its issuer too.
  const certificates = bags(certBag ?? "").flatMap((bag) => parseCertificate(bag) ?? []);
  const now = new Date();
  const found = (keys as forge.pki.rsa.PrivateKey[])
    .flatMap((key) => certificates.filter(({ modulus }) => modulus.equals(key.n)).map((rest) => ({ key, ...rest })))
    .map((item) => ({ ...item, current: item.validFrom <= now && now <= item.validTo }))
    .sort((a, b) => Number(b.current) - Number(a.current) || b.validTo.getTime() - a.validTo.getTime())[0];
  if (!found) throw new InvalidCertificateError("key");
  const { key, certificate, validFrom, validTo, rucs } = found;
  const privateKey = der(forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(key)));
  return { privateKey, certificate, validFrom, validTo, rucs };
}

/** Null when its key is not RSA. */
function parseCertificate(bag: forge.pkcs12.Bag) {
  // node-forge leaves `cert` empty when it does not know the issuer's signature, e.g. ECDSA.
  let cert = bag.cert;
  try {
    cert ??= forge.pki.certificateFromAsn1(bag.asn1);
  } catch {
    return null;
  }
  const subject = cert.subject.attributes.map(({ value }) => String(value)).join(" ");
  return {
    modulus: (cert.publicKey as forge.pki.rsa.PublicKey).n,
    certificate: der(bag.cert ? forge.pki.certificateToAsn1(cert) : bag.asn1),
    validFrom: cert.validity.notBefore,
    validTo: cert.validity.notAfter,
    rucs: [...new Set(subject.match(/(?<!\d)(10|15|16|17|20)\d{9}(?!\d)/g))],
  };
}

// The file says how many times to hash its password: without a limit, a small one keeps the Worker busy for
// seconds. OpenSSL writes 2,048 and workerd does not go over 100,000.
(forge.pki as unknown as { pbe: { maxIterations: number } }).pbe.maxIterations = 100_000;
// node-forge reads the password as Latin-1, so it could not open files whose password has an ñ. This also makes it faster.
(forge.pkcs5 as { pbkdf2: unknown }).pbkdf2 = (
  password: string,
  salt: string,
  iterations: number,
  length: number,
  digest: { algorithm: string },
) =>
  pbkdf2Sync(Buffer.from(password, "utf8"), Buffer.from(salt, "latin1"), iterations, length, digest.algorithm).toString(
    "latin1",
  );

function open(pfx: Uint8Array, password: string): forge.pkcs12.Pkcs12Pfx {
  let asn1: forge.asn1.Asn1;
  try {
    asn1 = forge.asn1.fromDer(Buffer.from(pfx).toString("latin1"));
  } catch {
    throw new InvalidCertificateError("file");
  }
  try {
    return forge.pkcs12.pkcs12FromAsn1(asn1, false, password);
  } catch (error) {
    throw new InvalidCertificateError(/password/i.test(String(error)) ? "password" : "file");
  }
}

const der = (asn1: forge.asn1.Asn1) => new Uint8Array(Buffer.from(forge.asn1.toDer(asn1).getBytes(), "latin1"));
