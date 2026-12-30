import { X509Certificate } from "node:crypto";
import { SignedXml } from "xml-crypto";

/** Checks the signature of a document with a library that shares nothing with our code. */
export function hasValidSignature(xml: string): boolean {
  const der = /<ds:X509Certificate>(.+?)</.exec(xml)?.[1] ?? "";
  const verifier = new SignedXml({ publicCert: new X509Certificate(Buffer.from(der, "base64")).toString() });
  const signature = /<ds:Signature .*<\/ds:Signature>/s.exec(xml)?.[0] ?? "";
  // Alone, the element needs the prefix that the root declares.
  verifier.loadSignature(
    signature.replace("<ds:Signature ", '<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#" '),
  );
  try {
    return verifier.checkSignature(xml);
  } catch {
    return false;
  }
}
