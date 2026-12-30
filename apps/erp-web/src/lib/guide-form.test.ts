import type { PartyResponse } from "@ticketya/erp-api/schemas/parties";
import { expect, it } from "vitest";
import {
  checkCarriage,
  checkGuide,
  destinationOf,
  emptyCarriage,
  emptyGuide,
  type GuideDraft,
  type GuideLine,
  guideOf,
  originOf,
  placesOf,
  type SavedTransport,
  withLeft,
} from "./guide-form";

const TODAY = "2026-12-30";
const driver = {
  id: "d1",
  idType: "dni" as const,
  idNumber: "12345678",
  firstNames: "Luis",
  lastNames: "Prueba",
  licence: "Q12345678",
};
const SAVED: SavedTransport = {
  drivers: [driver],
  vehicles: [{ id: "v1", plate: "ABC123", description: null }],
  carriers: [{ id: "c1", ruc: "20999999001", name: "Transportes Prueba S.A.", mtcNumber: null }],
};
const carriage = { ...emptyCarriage(TODAY), weight: "12.5", packages: "1", driver: "d1", vehicle: "v1" };

const party = (address: string | null, ...addresses: string[]) =>
  ({
    id: "p1",
    isCustomer: true,
    address,
    ubigeo: address && "150122",
    addresses: addresses.map((other, index) => ({
      id: `a${index}`,
      label: null,
      address: other,
      ubigeo: "150101",
      reference: null,
    })),
  }) as unknown as PartyResponse["party"];

const line = (changes: Partial<GuideLine>): GuideLine => ({
  key: "l1",
  found: null,
  description: "Tubos cortados",
  unit: "NIU",
  quantity: "1,250.5",
  ...changes,
});
const guide = (changes: Partial<GuideDraft>): GuideDraft => ({
  ...emptyGuide(TODAY),
  recipient: party("Av. Uno 1"),
  lines: [line({})],
  carriage,
  ...changes,
});
const check = (draft: GuideDraft, roles: ("owner" | "sales")[] = ["owner"]) =>
  checkGuide(draft, { places: placesOf(party("Av. Uno 1")), transport: SAVED, today: TODAY, roles });

it("copies the saved driver, vehicle or carrier, without their ids", () => {
  const { id: _, ...copy } = driver;
  expect(checkCarriage(carriage, SAVED, TODAY).request).toEqual({
    transportDate: TODAY,
    transport: { kind: "private", plate: "ABC123", driver: copy },
    grossWeight: { value: "12.5", unit: "KGM" },
    packages: 1,
  });
  expect(
    checkCarriage({ ...carriage, kind: "public", carrier: "c1", note: " Frágil " }, SAVED, TODAY).request,
  ).toMatchObject({
    transport: { kind: "public", carrier: { ruc: "20999999001", name: "Transportes Prueba S.A.", mtcNumber: null } },
    note: "Frágil",
  });
  expect(
    checkCarriage({ ...carriage, kind: "private_light", driver: "", vehicle: "" }, SAVED, TODAY).request,
  ).toMatchObject({
    transport: { kind: "private_light" },
  });
});

it("says what is missing or wrong in how the goods travel", () => {
  const wrong = (changes: Partial<typeof carriage>) =>
    Object.keys(checkCarriage({ ...carriage, ...changes }, SAVED, TODAY).errors);
  expect(wrong({ transportDate: "2026-12-29" })).toEqual(["transportDate"]);
  expect(wrong({ transportDate: "30/12" })).toEqual(["transportDate"]);
  for (const weight of ["", "0", "1.2345", "-1", "1234567890123"])
    expect(wrong({ weight }), weight).toEqual(["weight"]);
  for (const packages of ["", "0", "1.5", "1000000"]) expect(wrong({ packages }), packages).toEqual(["packages"]);
  // Also one that somebody deleted meanwhile.
  expect(wrong({ driver: "gone", vehicle: "" })).toEqual(["driver", "vehicle"]);
  expect(wrong({ kind: "public" })).toEqual(["carrier"]);
});

it("takes the only address of the recipient, until another is typed", () => {
  const only = placesOf(party("Av. Uno 1"));
  expect(destinationOf({ destination: null }, only)).toEqual({ address: "Av. Uno 1", ubigeo: "150122" });
  const several = placesOf(party("Av. Uno 1", "Obra 2"));
  expect(several.map(({ address }) => address)).toEqual(["Av. Uno 1", "Obra 2"]);
  expect(destinationOf({ destination: null }, several)).toEqual({ address: "", ubigeo: null });
  expect(destinationOf({ destination: { address: "", ubigeo: null } }, only)).toEqual({ address: "", ubigeo: null });
  expect(placesOf(undefined)).toEqual([]);
});

it("leaves from the address of the company only in its main branch", () => {
  const company = { address: "Av. Fiscal 1", ubigeo: "150101" };
  const branch = { address: "Jr. Dos 2", ubigeo: "150122", establishmentCode: "0001" } as Parameters<
    typeof originOf
  >[1];
  expect(originOf(company, branch)).toEqual({ address: "Jr. Dos 2", ubigeo: "150122", ofCompany: false });
  expect(originOf(company, { ...branch, establishmentCode: "0000" }).address).toBe("Av. Fiscal 1");
  expect(originOf({ address: null, ubigeo: null }, { ...branch, establishmentCode: "0000" }).address).toBe("Jr. Dos 2");
});

it("builds the request of a guide", () => {
  const found = { product: { id: "p9", active: true, deletedAt: null } } as GuideLine["found"];
  expect(check(guide({ lines: [line({ found }), line({ key: "l2" })] })).request).toMatchObject({
    recipientId: "p1",
    reason: { kind: "sale", movesStock: false },
    destination: { address: "Av. Uno 1", ubigeo: "150122" },
    lines: [
      { productId: "p9", quantity: "1250.5" },
      { description: "Tubos cortados", unit: "NIU", quantity: "1250.5" },
    ],
  });
  expect(check(guide({ reason: "other", reasonText: " Para reparar ", leaves: "no" })).request?.reason).toEqual({
    kind: "other",
    description: "Para reparar",
    movesStock: false,
  });
});

it("never guesses if the goods leave the stock, and only the warehouse takes them out without a sale", () => {
  const other = guide({ reason: "other", reasonText: "Para reparar", leaves: "yes" });
  expect(check({ ...other, leaves: "" }).errors).toEqual({ leaves: "Elige una de las dos." });
  expect(check(other).request?.reason).toMatchObject({ movesStock: true });
  expect(Object.keys(check(other, ["sales"]).errors)).toEqual(["leaves"]);
  expect(check({ ...other, leaves: "no" }, ["sales"]).errors).toEqual({});
  expect(check(guide({}), ["sales"]).errors).toEqual({});
});

it("says what is missing of a guide", () => {
  const empty = checkGuide(emptyGuide(TODAY), { places: [], transport: SAVED, today: TODAY, roles: ["owner"] });
  expect(empty.request).toBeNull();
  expect(Object.keys(empty.errors).sort()).toEqual(
    ["address", "driver", "lines", "packages", "recipient", "ubigeo", "vehicle", "weight"].sort(),
  );
  const wrong = check(guide({ lines: [line({ description: " ", quantity: "0" })] })).errors;
  expect(Object.keys(wrong).sort()).toEqual(["l1.description", "l1.quantity"]);
});

it("stops what the API would refuse without saying which line it is", () => {
  const product = { id: "p9", active: true, deletedAt: null };
  const wrong = (changes: object, quantity = "1") => {
    const found = { product: { ...product, ...changes } } as GuideLine["found"];
    return check(guide({ lines: [line({ found, quantity })] })).errors;
  };
  expect(wrong({})).toEqual({});
  expect(wrong({}, "9999999")).toEqual({});
  // Such as a code read into the quantity.
  expect(Object.keys(wrong({}, "75012345"))).toEqual(["l1.quantity"]);
  expect(Object.keys(wrong({ active: false }))).toEqual(["l1.quantity"]);
  expect(Object.keys(wrong({ deletedAt: "2026-12-30T00:00:00.000Z" }))).toEqual(["l1.quantity"]);
  const lines = Array.from({ length: 501 }, (_, index) => line({ key: `l${index}` }));
  expect(Object.keys(check(guide({ lines })).errors)).toEqual(["lines"]);
});

it("sells only to customers, and sends anything else to anyone", () => {
  const supplier = { ...party("Av. Uno 1"), isCustomer: false };
  expect(Object.keys(check(guide({ recipient: supplier })).errors)).toEqual(["recipient"]);
  expect(
    check(guide({ recipient: supplier, reason: "other", reasonText: "Para reparar", leaves: "no" })).errors,
  ).toEqual({});
});

it("takes from a factura what is left to send of it, and no more", () => {
  const nail = {
    productId: "p1",
    code: "CLA",
    description: "Clavo",
    unitName: "Unidad",
    quantity: "4.0000",
    certain: "4.0000",
  };
  const bolt = { ...nail, productId: "p2", quantity: "1.5000", certain: "1.5000" };
  // Whoever bought it receives it, customer or not today.
  const buyer = { ...party("Av. Uno 1"), isCustomer: false };
  const draft = { ...guideOf({ id: "d1" }, [nail, bolt], buyer, TODAY), carriage };
  expect(check(draft).request).toMatchObject({
    salesDocumentId: "d1",
    reason: { kind: "sale", movesStock: false },
    lines: [
      { productId: "p1", description: "Clavo", quantity: "4" },
      { productId: "p2", quantity: "1.5" },
    ],
  });
  const asking = (quantity: string) =>
    check({ ...draft, lines: draft.lines.map((line) => (line.key === "p2" ? { ...line, quantity } : line)) }).errors;
  expect(asking("1")).toEqual({});
  expect(asking("1.6")).toEqual({ "p2.quantity": "Quedan 1.5 por enviar." });
  expect(Object.keys(asking("0"))).toEqual(["p2.quantity"]);

  // Somebody else sent the bolts, and a part of the nails.
  const lines = withLeft(draft.lines, [{ ...nail, quantity: "3.0000", certain: "3.0000" }]);
  expect(check({ ...draft, lines }).errors).toEqual({
    "p1.quantity": "Quedan 3 por enviar.",
    "p2.quantity": "Quedan 0 por enviar.",
  });
  // What came back may have been sent before or not: they say how much is left.
  const unknown = guideOf({ id: "d1" }, [{ ...nail, certain: "0.0000" }], buyer, TODAY);
  expect(unknown.lines[0]?.quantity).toBe("");
});
