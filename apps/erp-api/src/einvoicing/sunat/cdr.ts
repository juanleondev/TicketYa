import { Buffer } from "node:buffer";
import { strToU8, unzipSync, zipSync } from "fflate";
import type { Issue, Payload, Receipt, Registered } from "../provider";
import { decodeXml, elements, plainText, textOf } from "./read-xml";

/** SUNAT's signed answer (CDR), read. */
export type Cdr = {
  /** 0 or from 4000 on: accepted. */
  code: number;
  issue: Issue;
  observations: Issue[];
  registered: Registered;
  receipt: Receipt;
};

/** A CDR takes a few KB. More than this is not one. */
const MAX_BYTES = 5_000_000;

/** What `sendBill` and `sendSummary` take: the XML alone in a ZIP. */
export const zipPayload = ({ fileName, xml }: Payload): Uint8Array =>
  zipSync({ [`${fileName}.xml`]: strToU8(xml) }, { mtime: new Date("2026-01-01T12:00:00") });

/**
 * Reads the CDR of the file we sent. Null when it cannot be read or is about another document, so
 * nobody takes it for an answer. Without `sent`, whoever asks already named the file by its ticket.
 */
export function readCdr(content: string | null, sent?: string): Cdr | null {
  if (!content) return null;
  const zip = new Uint8Array(Buffer.from(content, "base64"));
  const file = xmlIn(zip);
  if (!file) return null;
  const { entry, xml } = file;

  const [answer = ""] = elements(xml, "DocumentResponse");
  const [response = ""] = elements(answer, "Response");
  const code = textOf(response, "ResponseCode");
  if (!code || !/^\d{1,4}$/.test(code)) return null;
  if (sent) {
    // "F001-1" or "RA-20261230-1". Some systems pad the number with zeros.
    const id = sent.replace(/^\d{11}-(?:\d\d-)?/, "");
    const about = textOf(response, "ReferenceID")?.replace(/-0+(?=\d)/g, "-");
    if (about !== id && !about?.endsWith(`-${id}`)) return null;
  }

  const [recipient = ""] = elements(answer, "RecipientParty");
  return {
    code: Number(code),
    issue: { code: code.padStart(4, "0"), message: textOf(response, "Description") ?? "" },
    observations: elements(xml, "Note").flatMap((note) => observation(textOf(`<n>${note}</n>`, "n"))),
    registered: {
      total: null,
      // "6-20000000002": the type of the document and its number.
      customerId: /^\w-(\w{3,})$/.exec(textOf(recipient, "ID") ?? "")?.[1] ?? null,
      issueDate: null,
      hash: textOf(answer, "DocumentHash"),
    },
    receipt: { fileName: `${sent ? `R-${sent}` : entry}.zip`, zip },
  };
}

/** Null when it is not a ZIP with an XML. */
function xmlIn(zip: Uint8Array): { entry: string; xml: string } | null {
  try {
    // Some bring an empty folder too.
    const files = unzipSync(zip, {
      filter: ({ name, originalSize }) => /\.xml$/i.test(name) && originalSize < MAX_BYTES,
    });
    const [file] = Object.entries(files);
    if (!file) return null;
    const [path, bytes] = file;
    return { entry: path.replace(/^.*[/\\]|\.xml$/gi, ""), xml: decodeXml(bytes) };
  } catch {
    return null;
  }
}

/**
 * What the QR of a guide has to say: an address of SUNAT that comes in the CDR with which it accepts it (article 35 of
 * its resolution 097-2012, as 000123-2022 left it). No document of SUNAT that we found names its element, so it is
 * looked for by what it is. Null if it is not there.
 */
export function guideQrOf(zip: Uint8Array): string | null {
  const file = xmlIn(zip);
  const [address] = file ? (plainText(file.xml).match(QR_ADDRESS) ?? []) : [];
  return address ?? null;
}
const QR_ADDRESS = /https:\/\/(?:[\w-]+\.)+sunat\.gob\.pe\/[^\s<>"']*\bhashqr=[^\s<>"']+/i;

/** In base64, every ZIP starts like this. */
export const isZip = (content: string) => content.startsWith("UEsD");

/** An answer that `readCdr` could not read, to keep it as it came. */
export function unreadReceipt(content: string | null, name: string): { receipt?: Receipt } {
  const zip = new Uint8Array(Buffer.from(content ?? "", "base64"));
  return zip.length ? { receipt: { fileName: `R-${name}.zip`, zip } } : {};
}

/** "4252 - The text" */
function observation(note: string | null): Issue[] {
  if (!note) return [];
  const [, code, message] = /^(\d{4})\s*[-:]?\s*([\s\S]*)$/.exec(note) ?? [];
  return [{ code: code ?? "", message: message ?? note }];
}
