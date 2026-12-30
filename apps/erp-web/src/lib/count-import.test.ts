import { expect, test } from "vitest";
import { codeTypeOf, countRows, readTable } from "./count-import";

const sheet = (...rows: string[][]) => ({ name: "Hoja1", rows: rows.map((cells, i) => ({ number: i + 1, cells })) });

test("recognizes what we export, and a file with a title above", () => {
  const ours = readTable(
    sheet(["Producto", "Código", "Código comercial", "Contado", "Sistema", "Diferencia"], ["Clavo", "000001"]),
  );
  expect(ours).toMatchObject({ code: 1, quantity: 3, codeType: "internal" });
  expect(ours.rows).toHaveLength(1);
  expect(codeTypeOf(ours.names, 2)).toBe("commercial");
  // Another system may have one with the same name.
  expect(readTable(sheet(["Código", "Código comercial", "Cantidad"])).codeType).toBe("any");
  const other = readTable(sheet(["Inventario de diciembre"], [" CÓDIGO DE BARRAS: ", "", "Cant."], ["775", "", "2"]));
  expect(other).toMatchObject({ code: 0, quantity: 2, codeType: "barcode" });
  expect(other.names).toEqual(["CÓDIGO DE BARRAS:", "Columna B", "Cant."]);
  expect(other.rows.map(({ number }) => number)).toEqual([3]);
});

test("without names it knows, they are chosen", () => {
  const table = readTable(sheet(["Item", "Conteo 1"], ["A-1", "3"], ["A-2", "4"]));
  expect(table).toMatchObject({
    code: null,
    quantity: null,
    codeType: "any",
    names: ["Columna A: Item", "Columna B: Conteo 1"],
  });
  // The header is not a row with a problem.
  expect(countRows(table, { code: 0, quantity: 1 })).toEqual({
    rows: [
      { code: "A-1", quantity: "3" },
      { code: "A-2", quantity: "4" },
    ],
    numbers: [2, 3],
    problems: [],
    blank: 0,
    header: 1,
  });
});

test("says every row that cannot be read, and leaves alone those nobody counted", () => {
  const { rows } = sheet(
    ["A-1", "0"],
    ["A-2"],
    ["", "", "nota"],
    ["A-3", "1,5"],
    ["\u200b", "30"],
    ["A-4", "-1"],
    ["A-5", " 1,200 "],
  );
  const read = countRows({ rows, code: 0 }, { code: 0, quantity: 1 });
  expect(read.rows).toEqual([
    { code: "A-1", quantity: "0" },
    { code: "A-5", quantity: "1200" },
  ]);
  expect(read.numbers).toEqual([1, 7]);
  expect(read.blank).toBe(1);
  expect(read.header).toBeNull();
  expect(read.problems).toEqual([
    { number: 4, code: "A-3", problem: "La cantidad no es válida: 1,5" },
    { number: 5, code: "", problem: "Falta el código." },
    { number: 6, code: "A-4", problem: "La cantidad no es válida: -1" },
  ]);
});
