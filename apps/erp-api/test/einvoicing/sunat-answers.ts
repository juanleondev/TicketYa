import { strToU8, zipSync } from "fflate";
import { RUC } from "./samples";

/** SUNAT's answers, written by us from its manual. Those copied from its test service are in `answers`. */
export const soap = (body: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><soap-env:Envelope xmlns:soap-env="http://schemas.xmlsoap.org/soap/envelope/"><soap-env:Header/><soap-env:Body>${body}</soap-env:Body></soap-env:Envelope>`;

export const result = (method: string, content: string) =>
  soap(`<br:${method}Response xmlns:br="http://service.sunat.gob.pe">${content}</br:${method}Response>`);

export const fault = (code: string, message = "Mensaje de SUNAT") =>
  soap(
    `<soap-env:Fault><faultcode>soap-env:Client.${code}</faultcode><faultstring>${message}</faultstring></soap-env:Fault>`,
  );

type CdrOptions = { id?: string; name?: string; notes?: string[]; hash?: string; encoding?: "UTF-8" | "ISO-8859-1" };

/** A CDR in its ZIP, in base64. */
export function cdr(
  code: string,
  { id = "F001-1", name = `${RUC}-01-F001-1`, notes = [], hash, encoding = "UTF-8" }: CdrOptions = {},
): string {
  const xml =
    `<?xml version="1.0" encoding="${encoding}"?><ar:ApplicationResponse xmlns:ar="a" xmlns:cbc="b" xmlns:cac="c"><cbc:ID>1</cbc:ID>` +
    notes.map((note) => `<cbc:Note>${note}</cbc:Note>`).join("") +
    `<cac:DocumentResponse><cac:Response><cbc:ReferenceID>${id}</cbc:ReferenceID><cbc:ResponseCode listAgencyName="PE:SUNAT">${code}</cbc:ResponseCode><cbc:Description>Descripción de &quot;${id}&quot;</cbc:Description></cac:Response>` +
    (hash ? `<cac:DocumentReference><cbc:DocumentHash>${hash}</cbc:DocumentHash></cac:DocumentReference>` : "") +
    `<cac:RecipientParty><cac:PartyIdentification><cbc:ID>6-20000000002</cbc:ID></cac:PartyIdentification></cac:RecipientParty></cac:DocumentResponse></ar:ApplicationResponse>`;
  const bytes = encoding === "UTF-8" ? strToU8(xml) : new Uint8Array(Buffer.from(xml, "latin1"));
  return Buffer.from(zipSync({ "dummy/": new Uint8Array(), [`R-${name}.xml`]: bytes })).toString("base64");
}
