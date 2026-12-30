import type { ImportCountRequest, ImportCountResponse } from "@ticketya/erp-api/schemas/stock-counts";
import type { Sheet, SheetRow } from "@ticketya/shared/xlsx-read";
import { formatQuantity, parseAmount } from "./amounts";
import { checkQuantity } from "./transfers";

/** What the API takes at once. */
export const MAX_ROWS = 5000;

export type CodeType = ImportCountRequest["codeType"];
export const CODE_TYPES: Record<CodeType, string> = {
  any: "Cualquiera de ellos",
  internal: "Código",
  commercial: "Código comercial",
  barcode: "Código de barras",
  previous: "Código anterior",
};

/** Of the sheet, from 0. */
export interface Columns {
  code: number;
  quantity: number;
}

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
/** The clearest first. */
const CODE_NAMES: [string, CodeType][] = [
  ["codigo", "any"],
  ["codigo interno", "internal"],
  ["codigo comercial", "commercial"],
  ["sku", "commercial"],
  ["codigo de barras", "barcode"],
  ["codigo barras", "barcode"],
  ["ean", "barcode"],
  ["codigo anterior", "previous"],
  ["cod", "any"],
];
const QUANTITY_NAMES = ["contado", "cantidad contada", "conteo", "conteo fisico", "fisico", "cantidad", "cant"];

/** Which code a column has, by its header. "Código" may be of any system, unless the file is what we export. */
export function codeTypeOf(names: readonly string[], column: number | null): CodeType {
  const all = names.map(plain);
  const type = CODE_NAMES.find(([name]) => name === all[column ?? -1])?.[1] ?? "any";
  const ours = ["codigo comercial", "sistema", "diferencia"].every((name) => all.includes(name));
  return ours && all[column ?? -1] === "codigo" ? "internal" : type;
}

export interface Table {
  /** What each column is called, by its header or its letter. */
  names: string[];
  /** What is under the header. */
  rows: SheetRow[];
  /** Recognized, or null to choose them. */
  code: number | null;
  quantity: number | null;
  codeType: CodeType;
}

const letter = (index: number): string =>
  (index >= 26 ? letter(Math.floor(index / 26) - 1) : "") + String.fromCharCode(65 + (index % 26));

/** Finds the header, which may have a title above, and the columns by their names. */
export function readTable({ rows }: Sheet): Table {
  const width = rows.reduce((most, { cells }) => Math.max(most, cells.length), 0);
  const letters = Array.from({ length: width }, (_, index) => `Columna ${letter(index)}`);
  for (const [position, { cells }] of rows.slice(0, 20).entries()) {
    const names = Array.from(cells, plain);
    const found = CODE_NAMES.find(([name]) => names.includes(name));
    const counted = QUANTITY_NAMES.find((name) => names.includes(name));
    if (!found || !counted) continue;
    const code = names.indexOf(found[0]);
    const headers = letters.map((name, index) => cells[index]?.trim() || name);
    return {
      names: headers,
      rows: rows.slice(position + 1),
      code,
      quantity: names.indexOf(counted),
      codeType: codeTypeOf(headers, code),
    };
  }
  // To tell them apart, what the first row says, which is usually the header.
  const names = letters.map((name, index) => {
    const text = rows[0]?.cells[index]?.trim().slice(0, 40);
    return text ? `${name}: ${text}` : name;
  });
  return { names, rows, code: null, quantity: null, codeType: "any" };
}

export interface RowProblem {
  /** As Excel numbers it. */
  number: number;
  code: string;
  problem: string;
}

export interface CountRows {
  rows: ImportCountRequest["rows"];
  /** Of each one, as Excel numbers it. */
  numbers: number[];
  problems: RowProblem[];
  /** Products without a quantity: nobody counted them. */
  blank: number;
  /** The row that was taken for the header, for being the first one and its quantity not a number. */
  header: number | null;
}

/** Without what nobody sees, which the API does not take for a code. */
const visible = (text = "") => text.replace(/\p{Cf}/gu, "").trim();

/** What is sent, and what is wrong before sending it. Nothing with something written is left out in silence. */
export function countRows(table: Pick<Table, "rows" | "code">, columns: Columns): CountRows {
  const result: CountRows = { rows: [], numbers: [], problems: [], blank: 0, header: null };
  for (const [position, { number, cells }] of table.rows.entries()) {
    const code = visible(cells[columns.code]);
    const typed = visible(cells[columns.quantity]);
    if (!typed) {
      if (code) result.blank += 1;
      continue;
    }
    const wrong = checkQuantity(typed, { zero: true });
    // Chosen by hand, the header may still be there.
    if (table.code === null && position === 0 && wrong) {
      result.header = number;
      continue;
    }
    if (!code) result.problems.push({ number, code, problem: "Falta el código." });
    else if (code.length > 100) result.problems.push({ number, code, problem: "El código es demasiado largo." });
    else if (wrong) result.problems.push({ number, code, problem: `La cantidad no es válida: ${typed.slice(0, 40)}` });
    else {
      result.rows.push({ code, quantity: parseAmount(typed, "quantity") ?? "" });
      result.numbers.push(number);
    }
  }
  return result;
}

export const PROBLEMS: Record<ImportCountResponse["problems"][number]["problem"], string> = {
  unknown: "Ningún producto tiene este código.",
  ambiguous: "Es el código de varios productos.",
  repeated: "El producto ya está en otra fila de arriba.",
  service: "Es un servicio: no tiene stock.",
  in_another_count: "Ya se contó en otro conteo abierto.",
  already_counted: "Ya se contó en este conteo.",
  count_again: "Después de esa hora entró stock, o lo contó otro conteo. Cuéntalo de nuevo.",
};

/** What the API found, with the rows as Excel numbers them. */
export const problemsOf = ({ problems }: ImportCountResponse, numbers: readonly number[]): RowProblem[] =>
  problems.map(({ row, code, problem, counted }) => ({
    number: numbers[row] ?? 0,
    code,
    problem: counted ? `En este conteo ya hay ${formatQuantity(counted)}.` : PROBLEMS[problem],
  }));
