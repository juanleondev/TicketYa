import { strToU8, zipSync } from "fflate";
import { expect, it } from "vitest";
import { buildXlsx } from "./xlsx";
import { NotXlsxError, readXlsx } from "./xlsx-read";

/** As Excel writes it: shared texts, styles and a hidden sheet first. */
const excel = (rows: string, more: Record<string, string> = {}) =>
  zipSync(
    Object.fromEntries(
      Object.entries({
        "xl/workbook.xml":
          '<workbook xmlns:r="x"><sheets><sheet name="Listas" sheetId="1" state="hidden" r:id="rId1"/><sheet name="Conteo &amp; más" sheetId="2" r:id="rId2"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels":
          '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Target="/xl/worksheets/sheet2.xml" Id="rId2"/></Relationships>',
        "xl/worksheets/sheet1.xml":
          '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>',
        "xl/worksheets/sheet2.xml": `<worksheet><cols><col min="1" max="2"/></cols><sheetData>${rows}</sheetData></worksheet>`,
        "xl/sharedStrings.xml":
          '<sst><si><t>Código</t></si><si><r><t xml:space="preserve">Ca </t></r><r><rPr><b/></rPr><t>&lt;ja&gt;</t></r><rPh sb="0" eb="1"><t>no</t></rPh></si><si/></sst>',
        "xl/styles.xml":
          '<styleSheet><numFmts count="3"><numFmt numFmtId="166" formatCode="000000"/><numFmt numFmtId="164" formatCode="dd/mm"/><numFmt numFmtId="165" formatCode="0 &quot;docenas&quot;"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"><alignment/></xf><xf numFmtId="14"/><xf numFmtId="166"/></cellXfs></styleSheet>',
        ...more,
      }).map(([name, text]) => [name, strToU8(text)]),
    ),
  );

it("reads what we export", () => {
  const file = buildXlsx([
    {
      name: "Conteo 1",
      columns: [{ header: "Código" }, { header: "Contado" }],
      rows: [["000012", null], [null], ["A&B", 2.5]],
    },
  ]);
  expect(readXlsx(file)).toEqual({
    name: "Conteo 1",
    rows: [
      { number: 1, cells: ["Código", "Contado"] },
      { number: 2, cells: ["000012"] },
      { number: 4, cells: ["A&B", "2.5"] },
    ],
  });
});

it("reads the first visible sheet of a file saved by Excel", () => {
  const { name, rows } = readXlsx(
    excel(
      '<row r="2" spans="1:3"><c r="A2" t="s"><v>0</v></c><c r="C2" t="s"><v>1</v></c><c r="D2" s="2"/></row>' +
        '<row r="3"/><row r="5"><c r="AA5"><v>7750000000017</v></c></row>' +
        "<row><c><v>7.750000000017E12</v></c><c><v>0.30000000000000004</v></c><c><v>1E-7</v></c><c><v>-3</v></c><c><v>99.9999999999986</v></c><c><v>-2.78E-17</v></c></row>",
    ),
  );
  expect(name).toBe("Conteo & más");
  expect(rows.map(({ number }) => number)).toEqual([2, 5, 6]);
  expect(rows[0]?.cells).toEqual(["Código", "", "Ca <ja>"]);
  expect(rows[1]?.cells[26]).toBe("7750000000017");
  expect(rows[2]?.cells).toEqual(["7750000000017", "0.3", "0.0000001", "-3", "100", "0"]);
});

it("never takes for a number what is not one", () => {
  const [row] = readXlsx(
    excel(
      '<row r="1"><c r="A1" s="1"><v>46024</v></c><c r="B1" s="3"><v>46024.5</v></c><c r="C1" s="2"><v>3</v></c>' +
        '<c r="D1"><f>SUM(B2:B3)</f></c><c r="E1" t="str"><f>A1</f><v>12</v></c><c r="F1" t="e"><v>#N/A</v></c>' +
        '<c r="G1" t="b"><v>1</v></c><c r="H1"><f>B2</f><v></v></c><c r="I1" s="4"><v>2</v></c></row>',
    ),
  ).rows;
  expect(row?.cells).toEqual([
    "02/01/2026",
    "02/01/2026",
    "3",
    "=SUM(B2:B3)",
    "12",
    "#N/A",
    "VERDADERO",
    "=B2",
    "000002",
  ]);
});

it("refuses what is not an .xlsx", () => {
  expect(() => readXlsx(strToU8("codigo,cantidad\n1,2"))).toThrow(NotXlsxError);
  expect(() => readXlsx(zipSync({ "word/document.xml": strToU8("<x/>") }))).toThrow(NotXlsxError);
});
