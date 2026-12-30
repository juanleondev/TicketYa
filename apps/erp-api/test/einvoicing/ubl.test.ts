import { describe, expect, it } from "vitest";
import { parseRequest } from "../../src/einvoicing/provider";
import {
  type IssueRequestInput,
  issueRequestSchema,
  type VoidRequestInput,
  voidRequestSchema,
} from "../../src/einvoicing/request";
import { buildDocument, buildVoid, SIGNATURE_SLOT } from "../../src/einvoicing/sunat/ubl";
import { amountInWords } from "../../src/einvoicing/sunat/words";
import { boleta, creditNote, drill, factura, fullFactura, person, voidBoletas, voidFacturas } from "./samples";

const build = (request: IssueRequestInput) => buildDocument(parseRequest(issueRequestSchema, request));
const buildNotice = (request: VoidRequestInput) => buildVoid(parseRequest(voidRequestSchema, request));
/** One element per line, to read the differences. */
const pretty = (xml: string) => `${xml.replaceAll("><", ">\n<")}\n`;

describe("XML", () => {
  // The files are the expected XML. After changing them, check them against the UBL 2.1 schemas.
  it.each([
    ["factura", build(factura()), "20000000001-01-F001-1"],
    ["factura-full", build(fullFactura()), "20000000001-01-F001-2"],
    ["boleta", build(boleta()), "20000000001-03-B001-1"],
    ["credit-note", build(creditNote({ guides: ["T001-12"] })), "20000000001-07-FC01-1"],
    ["void-facturas", buildNotice(voidFacturas()), "20000000001-RA-20261230-1"],
    ["void-boletas", buildNotice(voidBoletas()), "20000000001-RC-20261230-1"],
  ])("writes %s", async (name, { xml, fileName }, expectedName) => {
    expect(fileName).toBe(expectedName);
    expect(xml.split(SIGNATURE_SLOT)).toHaveLength(2);
    await expect(pretty(xml)).toMatchFileSnapshot(`xml/${name}.xml`);
  });

  it("escapes what users type", () => {
    const { xml } = build(boleta({ lines: [{ ...drill, description: `Tubo 1/2" <PVC> & "codo" ]]>` }] }));
    expect(xml).toContain(`<cbc:Description>Tubo 1/2" &lt;PVC&gt; &amp; "codo" ]]&gt;</cbc:Description>`);
  });

  it("credits net amounts when the original line had a discount", () => {
    const line = { ...drill, discount: "10.00", value: "90.00", igv: "16.20", unitPrice: "53.1" };
    const totals = { ...creditNote().totals, taxed: "90.00", igv: "16.20", total: "106.20" };
    const { xml } = build(creditNote({ lines: [line], totals }));
    expect(xml).toContain(`<cac:Price><cbc:PriceAmount currencyID="PEN">45</cbc:PriceAmount></cac:Price>`);
    expect(xml).not.toContain("AllowanceCharge");
  });

  it("names the customer of a boleta", () => {
    expect(build(boleta({ customer: person })).xml).toContain(`<cbc:ID schemeID="1">00000001</cbc:ID>`);
  });
});

it.each([
  ["0.00", "CERO CON 00/100"],
  ["1.05", "UNO CON 05/100"],
  ["100.00", "CIEN CON 00/100"],
  ["121.50", "CIENTO VEINTIUNO CON 50/100"],
  ["1000.00", "MIL CON 00/100"],
  ["21031.99", "VEINTIUN MIL TREINTA Y UNO CON 99/100"],
  ["1000000.00", "UN MILLON CON 00/100"],
  ["201001100.10", "DOSCIENTOS UN MILLONES MIL CIEN CON 10/100"],
])("spells %s", (amount, words) => {
  expect(amountInWords(amount, "PEN")).toBe(`SON ${words} SOLES`);
});
