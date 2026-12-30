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
  originOf,
  placesOf,
  type SavedTransport,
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
const carriage = { ...emptyCarriage(TODAY), weight: "12.5", driver: "d1", vehicle: "v1" };

const party = (address: string | null, ...addresses: string[]) =>
  ({
    id: "p1",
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
  leaves: "yes",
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
  expect(originOf(company, branch).address).toBe("Jr. Dos 2");
  expect(originOf(company, { ...branch, establishmentCode: "0000" }).address).toBe("Av. Fiscal 1");
  expect(originOf({ address: null, ubigeo: null }, { ...branch, establishmentCode: "0000" }).address).toBe("Jr. Dos 2");
});

it("builds the request of a guide", () => {
  const found = { product: { id: "p9" } } as GuideLine["found"];
  expect(check(guide({ lines: [line({ found }), line({ key: "l2" })] })).request).toMatchObject({
    recipientId: "p1",
    reason: { kind: "sale", movesStock: true },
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
  expect(check(guide({ leaves: "" })).errors).toEqual({ leaves: "Elige una de las dos." });
  const other = guide({ reason: "other", reasonText: "Para reparar" });
  expect(Object.keys(check(other, ["sales"]).errors)).toEqual(["leaves"]);
  expect(check({ ...other, leaves: "no" }, ["sales"]).errors).toEqual({});
  expect(check(guide({}), ["sales"]).errors).toEqual({});
});

it("says what is missing of a guide", () => {
  const empty = checkGuide(emptyGuide(TODAY), { places: [], transport: SAVED, today: TODAY, roles: ["owner"] });
  expect(empty.request).toBeNull();
  expect(Object.keys(empty.errors).sort()).toEqual(
    ["address", "driver", "leaves", "lines", "recipient", "ubigeo", "vehicle", "weight"].sort(),
  );
  const wrong = check(guide({ lines: [line({ description: " ", quantity: "0" })] })).errors;
  expect(Object.keys(wrong).sort()).toEqual(["l1.description", "l1.quantity"]);
});
