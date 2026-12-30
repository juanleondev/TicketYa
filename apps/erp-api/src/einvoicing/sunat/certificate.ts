import { Buffer } from "node:buffer";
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

/** Opens a PFX/P12 file. It is slow (its password is hashed thousands of times): do it once, when it is uploaded. */
export function readCertificate(pfx: Uint8Array, password: string): SigningCertificate {
  const p12 = open(pfx, password);
  const bags = (type: string) => p12.getBags({ bagType: type })[type] ?? [];
  const { pkcs8ShroudedKeyBag, keyBag, certBag } = forge.pki.oids as Record<string, string>;
  const keys = [...bags(pkcs8ShroudedKeyBag ?? ""), ...bags(keyBag ?? "")].flatMap(({ key }) => key ?? []);
  // The file often brings the certificates of its issuer too.
  for (const key of keys as forge.pki.rsa.PrivateKey[]) {
    for (const { cert } of bags(certBag ?? "")) {
      const publicKey = cert?.publicKey as forge.pki.rsa.PublicKey | undefined;
      if (!cert || !publicKey?.n?.equals(key.n)) continue;
      const subject = cert.subject.attributes.map(({ value }) => String(value)).join(" ");
      return {
        privateKey: der(forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(key))),
        certificate: der(forge.pki.certificateToAsn1(cert)),
        validFrom: cert.validity.notBefore,
        validTo: cert.validity.notAfter,
        rucs: [...new Set(subject.match(/(?<!\d)(10|15|16|17|20)\d{9}(?!\d)/g))],
      };
    }
  }
  throw new InvalidCertificateError("key");
}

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
