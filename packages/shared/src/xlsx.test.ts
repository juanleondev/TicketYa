import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { buildXlsx, columnName } from "./xlsx";

describe("xlsx writer", () => {
  it("names columns like Excel", () => {
    expect([0, 25, 26, 51, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "AZ", "ZZ", "AAA"]);
  });

  it("writes a valid package with inline strings, money and dates", () => {
    const file = buildXlsx([
      {
        name: "Notas",
        columns: [{ header: "Nota" }, { header: "Total" }, { header: "Fecha" }, { header: "Cantidad" }],
        rows: [
          ["NV01-00000001 <A&B>", { type: "money", value: 12.5 }, { type: "date", value: 46_000.5 }, 2.5],
          [null, undefined, "", "bad\u0001char"],
        ],
      },
      { name: "Ítems", columns: [{ header: "Descripción" }], rows: [] },
    ]);
    const files = unzipSync(file);
    expect(Object.keys(files).sort()).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/workbook.xml",
      "xl/worksheets/sheet1.xml",
      "xl/worksheets/sheet2.xml",
    ]);

    const read = (name: string) => strFromU8(files[name] ?? new Uint8Array());
    expect(read("xl/workbook.xml")).toContain('<sheet name="Notas" sheetId="1" r:id="rId1"/>');
    expect(read("xl/workbook.xml")).toContain('<sheet name="Ítems" sheetId="2" r:id="rId2"/>');
    expect(read("[Content_Types].xml")).toContain("/xl/worksheets/sheet2.xml");
    expect(read("xl/styles.xml")).toContain('formatCode="#,##0.00"');
    expect(read("xl/styles.xml")).toContain('formatCode="yyyy-mm-dd hh:mm"');

    const sheet = read("xl/worksheets/sheet1.xml");
    expect(sheet).toContain('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Nota</t></is></c>');
    expect(sheet).toContain("NV01-00000001 &lt;A&amp;B&gt;");
    expect(sheet).toContain('<c r="B2" s="2"><v>12.5</v></c>');
    expect(sheet).toContain('<c r="C2" s="3"><v>46000.5</v></c>');
    expect(sheet).toContain('<c r="D2"><v>2.5</v></c>');
    expect(sheet).toContain(
      '<row r="3"><c r="D3" t="inlineStr"><is><t xml:space="preserve">badchar</t></is></c></row>',
    );
  });

  it("writes exact numbers as they are, and refuses anything else", () => {
    const write = (value: string) =>
      strFromU8(
        unzipSync(buildXlsx([{ name: "A", columns: [{ header: "N" }], rows: [[{ type: "decimal", value }]] }]))[
          "xl/worksheets/sheet1.xml"
        ] ?? new Uint8Array(),
      );
    expect(write("12345678901234.1234567")).toContain('<c r="A2"><v>12345678901234.1234567</v></c>');
    for (const value of ["", "1,5", "NaN", "1</v>"]) expect(() => write(value)).toThrow(RangeError);
  });
});
