import { strFromU8, unzipSync } from "fflate";

/**
 * Minimal .xlsx reader: the first visible sheet, as text. Enough to import a table without pulling a full
 * spreadsheet library. Not part of the index, so that pages without imports do not load it.
 */

export interface SheetRow {
  /** As Excel numbers it, from 1. */
  number: number;
  /** By column. Empty text where there is nothing. */
  cells: string[];
}
export interface Sheet {
  name: string;
  /** Without the empty ones. */
  rows: SheetRow[];
}

/** Unzipped, it has far more than a table to import. */
export class TooBigError extends Error {}

/** It is not an .xlsx: an old .xls, one with a password or anything else. */
export class NotXlsxError extends Error {}

/** Unzipped. Far more than a list of products takes: a small file can hold gigabytes. */
const MAX_BYTES = 60 * 1024 * 1024;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (text: string) =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, decimal, name) => {
    if (name) return ENTITIES[name] ?? all;
    const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/** The elements of that name, which may have a prefix, with what they have inside. */
const elements = (xml: string, name: string) =>
  [
    ...xml.matchAll(new RegExp(`<(?:\\w+:)?${name}(?=[\\s/>])([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, "g")),
  ].map(([, attributes = "", content = ""]) => ({ attributes, content }));
const attribute = (attributes: string, name: string) => {
  const found = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes);
  return found ? unescapeXml(found[1] ?? found[2] ?? "") : undefined;
};
/** With several formats, a text comes in parts. `rPh` is how to pronounce it. */
const textOf = (xml: string) =>
  elements(xml.replace(/<(?:\w+:)?rPh[\s>][\s\S]*?<\/(?:\w+:)?rPh>/g, ""), "t")
    .map(({ content }) => unescapeXml(content))
    .join("");

/** `B7` is 1. */
function columnIndex(ref: string): number {
  let index = 0;
  for (const letter of /^[A-Z]*/.exec(ref)?.[0] ?? "") index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

/**
 * How each style shows a number: as a date or an hour, which is what Excel makes of a `1-2` typed by hand, or with
 * zeros before it, as many digits as it says.
 */
function numberStyles(xml: string): ("date" | number)[] {
  const formats = new Map<string | undefined, "date" | number>();
  for (const id of [14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]) formats.set(String(id), "date");
  for (const { attributes } of elements(elements(xml, "numFmts")[0]?.content ?? "", "numFmt")) {
    // Without texts, colors and currencies.
    const code = (attribute(attributes, "formatCode") ?? "").replace(/"[^"]*"|\[[^\]]*\]|[\\_*]./g, "");
    const digits = /^0+$/.exec(code)?.[0].length ?? 0;
    formats.set(attribute(attributes, "numFmtId"), /[ymdhs]/i.test(code) && !/general/i.test(code) ? "date" : digits);
  }
  const styles = elements(elements(xml, "cellXfs")[0]?.content ?? "", "xf");
  return styles.map(({ attributes }) => formats.get(attribute(attributes, "numFmtId")) ?? 0);
}

/** `30/12/2026`. */
function dateText(serial: number): string {
  const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000);
  return Number.isNaN(date.getTime()) ? String(serial) : date.toISOString().slice(0, 10).split("-").reverse().join("/");
}

/** As Excel shows it, without the noise of a float: `0.30000000000000004` is `0.3`. */
function numberText(value: string): string {
  const number = Number(value);
  if (value.trim() === "" || !Number.isFinite(number)) return value;
  const digits = Number(number.toPrecision(15));
  // A long sum has more noise than that: `99.9999999999986`.
  const rounded = Number(digits.toFixed(9));
  const short = Math.abs(digits) < 1e9 && Math.abs(digits - rounded) < 1e-10 ? rounded : digits;
  // Never as `1e-7`.
  return Math.abs(short) < 1e-6 && short !== 0 ? short.toFixed(20).replace(/0+$/, "") : String(short);
}

export function readXlsx(file: Uint8Array): Sheet {
  let size = 0;
  const unzip = (wanted: (name: string) => boolean) => {
    try {
      return unzipSync(file, {
        filter: ({ name, originalSize }) => {
          if (!wanted(name)) return false;
          size += originalSize;
          if (size > MAX_BYTES) throw new TooBigError();
          return true;
        },
      });
    } catch (error) {
      throw error instanceof TooBigError ? error : new NotXlsxError();
    }
  };
  const parts = unzip((name) =>
    /^xl\/(workbook|sharedStrings|styles)\.xml$|^xl\/_rels\/workbook\.xml\.rels$/.test(name),
  );
  const part = (name: string) => (parts[name] ? strFromU8(parts[name]) : "");

  const sheets = elements(part("xl/workbook.xml"), "sheet").map(({ attributes }) => attributes);
  const first = sheets.find((sheet) => (attribute(sheet, "state") ?? "visible") === "visible");
  // The prefix of the relationships is always `r` in practice, but it does not have to be.
  const id = first && /\s\w+:id\s*=\s*["']([^"']*)/.exec(first)?.[1];
  const link = elements(part("xl/_rels/workbook.xml.rels"), "Relationship").find(
    ({ attributes }) => attribute(attributes, "Id") === id,
  );
  const target = link && attribute(link.attributes, "Target");
  if (!first || !id || !target) throw new NotXlsxError();
  const path = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
  const content = unzip((name) => name === path)[path];
  if (!content) throw new NotXlsxError();

  const strings = elements(part("xl/sharedStrings.xml"), "si").map(({ content }) => textOf(content));
  const styles = numberStyles(part("xl/styles.xml"));
  const cellText = (attributes: string, content: string): string => {
    const type = attribute(attributes, "t") ?? "n";
    if (type === "inlineStr") return textOf(content);
    const value = elements(content, "v")[0]?.content;
    // A formula nobody calculated: said, instead of taken for an empty cell.
    const formula = elements(content, "f")[0];
    if (value === undefined || (value === "" && type !== "str")) {
      return formula ? `=${unescapeXml(formula.content)}` : "";
    }
    if (type === "s") return strings[Number(value)] ?? "";
    // A check box is not a quantity.
    if (type === "b") return value === "1" ? "VERDADERO" : "FALSO";
    if (type !== "n") return unescapeXml(value);
    const style = styles[Number(attribute(attributes, "s") ?? 0)] ?? 0;
    if (style === "date") return dateText(Number(value));
    const text = numberText(value);
    return /^\d+$/.test(text) ? text.padStart(style, "0") : text;
  };

  const rows: SheetRow[] = [];
  let last = 0;
  for (const row of elements(strFromU8(content), "row")) {
    last = Number(attribute(row.attributes, "r")) || last + 1;
    const cells: string[] = [];
    let next = 0;
    for (const { attributes, content } of elements(row.content, "c")) {
      const ref = attribute(attributes, "r");
      const column = ref ? columnIndex(ref) : next;
      next = column + 1;
      // A sheet has 16,384 at most.
      if (column < 0 || column >= 16_384) continue;
      const text = cellText(attributes, content);
      if (text.trim() === "") continue;
      while (cells.length < column) cells.push("");
      cells[column] = text;
    }
    if (cells.length > 0) rows.push({ number: last, cells });
  }
  return { name: attribute(first, "name") ?? "", rows };
}
