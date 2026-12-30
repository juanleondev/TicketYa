import { Buffer } from "node:buffer";
import type { Payload } from "../provider";
import type { SigningCertificate } from "./certificate";
import { NAMESPACES, SIGNATURE_ID, SIGNATURE_SLOT, type Unsigned } from "./ubl";
import { namespaces } from "./xml";

const DSIG = "http://www.w3.org/2000/09/xmldsig#";
const C14N = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";

const base64 = (bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64");
const algorithm = (name: string, uri: string) => `<ds:${name} Algorithm="${uri}"></ds:${name}>`;

/**
 * Puts the XML signature (XMLDSig) in the document. SHA-1 is what SUNAT's manual uses. The
 * document is already canonical and its slot is empty, exactly as whoever checks it will see it
 * after taking the signature out, so its own text is what gets hashed.
 */
export async function sign({ fileName, root, xml }: Unsigned, certificate: SigningCertificate): Promise<Payload> {
  const parts = xml.split(SIGNATURE_SLOT);
  if (parts.length !== 2) throw new Error("The document must have one place for its signature");

  const encoder = new TextEncoder();
  const hash = base64(await crypto.subtle.digest("SHA-1", encoder.encode(xml)));
  const signedInfo = (declarations: string) =>
    `<ds:SignedInfo${declarations}>${algorithm("CanonicalizationMethod", C14N)}${algorithm(
      "SignatureMethod",
      `${DSIG}rsa-sha1`,
    )}<ds:Reference URI=""><ds:Transforms>${algorithm(
      "Transform",
      `${DSIG}enveloped-signature`,
    )}</ds:Transforms>${algorithm("DigestMethod", `${DSIG}sha1`)}<ds:DigestValue>${hash}</ds:DigestValue></ds:Reference></ds:SignedInfo>`;

  const key = await crypto.subtle.importKey(
    "pkcs8",
    certificate.privateKey,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-1" },
    false,
    ["sign"],
  );
  // On its own, the canonical form of this element repeats every namespace of the root.
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    encoder.encode(signedInfo(namespaces(NAMESPACES[root]))),
  );

  const element =
    `<ds:Signature Id="${SIGNATURE_ID}">${signedInfo("")}<ds:SignatureValue>${base64(signature)}</ds:SignatureValue>` +
    `<ds:KeyInfo><ds:X509Data><ds:X509Certificate>${base64(certificate.certificate)}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></ds:Signature>`;
  return {
    fileName,
    xml: `<?xml version="1.0" encoding="UTF-8"?>${parts.join(`<ext:ExtensionContent>${element}</ext:ExtensionContent>`)}`,
    hash,
  };
}
