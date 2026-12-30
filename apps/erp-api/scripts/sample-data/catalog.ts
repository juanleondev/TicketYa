import type { SUNAT_UNITS } from "../../src/schemas/product-catalogs";

/** Everything here is invented: brands, codes and prices. */
export const BRANDS = ["Andaro", "Brisko", "Corvex", "Delmar Pro", "Ferrundo", "Kuntur", "Norvik", "Rotalia", "Tekma"];

type UnitCode = keyof typeof SUNAT_UNITS;

interface Kind {
  family: string;
  group: string;
  unit: UnitCode;
  /** One product for each combination of its options, and of the brands. */
  options: readonly (readonly string[])[];
  name: (...options: string[]) => string;
  sku: (...options: string[]) => string;
  /** Soles, from the cheapest to the most expensive. */
  price: readonly [number, number];
}

const range = (from: number, to: number, step = 1) =>
  Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => String(from + i * step));

const FRACTIONS = ["1/4", "5/16", "3/8", "1/2", "5/8", "3/4", "7/8", "1", "1 1/4", "1 1/2", "2", "3"];
/** `1 1/4` is `114`: only for the codes. */
const digits = (text: string) => text.replace(/\D/g, "");

const KINDS: readonly Kind[] = [
  {
    family: "Rodamientos",
    group: "Rodamientos de bolas",
    unit: "NIU",
    options: [["60", "62", "63", "64"], range(0, 30).map((n) => n.padStart(2, "0")), ["", "-2RS", "-ZZ", "-2RS C3"]],
    name: (series, bore, seal) => `Rodamiento rígido de bolas ${series}${bore}${seal}`,
    sku: (series, bore, seal) => `${series}${bore}${seal.replace(" ", "")}`,
    price: [6, 480],
  },
  {
    family: "Rodamientos",
    group: "Rodamientos de rodillos cónicos",
    unit: "NIU",
    options: [["302", "303", "320", "322", "323"], range(3, 30).map((n) => n.padStart(2, "0"))],
    name: (series, bore) => `Rodamiento de rodillos cónicos ${series}${bore}`,
    sku: (series, bore) => `${series}${bore}`,
    price: [18, 900],
  },
  {
    family: "Rodamientos",
    group: "Chumaceras",
    unit: "C62",
    options: [["UCP", "UCF", "UCFL", "UCT"], range(201, 220)],
    name: (type, size) => `Chumacera ${type} ${size}`,
    sku: (type, size) => `${type}${size}`,
    price: [25, 380],
  },
  {
    family: "Fajas",
    group: "Fajas en V",
    unit: "NIU",
    options: [["A", "B", "C", "SPA", "SPB", "XPZ"], range(22, 150, 2)],
    name: (section, length) => `Faja en V ${section}-${length}`,
    sku: (section, length) => `${section}-${length}`,
    price: [9, 260],
  },
  {
    family: "Fajas",
    group: "Fajas dentadas",
    unit: "NIU",
    options: [["H", "L", "XL"], range(100, 600, 25), ["050", "075", "100"]],
    name: (pitch, length, width) => `Faja dentada ${length} ${pitch} ${width}`,
    sku: (pitch, length, width) => `${length}${pitch}${width}`,
    price: [22, 340],
  },
  {
    family: "Transmisión",
    group: "Cadenas",
    unit: "MTR",
    options: [
      ["35", "40", "50", "60", "80", "100"],
      ["simple", "doble", "triple"],
    ],
    name: (pitch, rows) => `Cadena de rodillos ANSI ${pitch} ${rows}`,
    sku: (pitch, rows) => `CAD-${pitch}-${rows.charAt(0).toUpperCase()}`,
    price: [28, 420],
  },
  {
    family: "Sellos",
    group: "Retenes",
    unit: "NIU",
    options: [range(10, 80, 5), range(22, 47, 5), ["7", "10"]],
    name: (inner, extra, width) => `Retén ${inner}x${Number(inner) + Number(extra)}x${width} mm`,
    sku: (inner, extra, width) => `RET-${inner}-${Number(inner) + Number(extra)}-${width}`,
    price: [4, 65],
  },
  {
    family: "Pernería",
    group: "Pernos",
    unit: "CEN",
    options: [FRACTIONS, range(1, 12), ["grado 2", "grado 5", "grado 8", "inoxidable"]],
    name: (diameter, length, grade) => `Perno hexagonal ${diameter}" x ${length}" ${grade}`,
    sku: (diameter, length, grade) =>
      `PH-${digits(diameter)}-${length}-${digits(grade) || "X"}${diameter.includes("/") ? "F" : ""}`,
    price: [12, 950],
  },
  {
    family: "Pernería",
    group: "Tuercas y arandelas",
    unit: "CEN",
    options: [
      ["Tuerca hexagonal", "Arandela plana", "Arandela de presión"],
      FRACTIONS,
      ["zincada", "negra", "inoxidable"],
    ],
    name: (piece, diameter, finish) => `${piece} ${diameter}" ${finish}`,
    sku: (piece, diameter, finish) =>
      `${piece
        .split(" ")
        .map((word) => word.charAt(0).toUpperCase())
        .join("")}-${digits(diameter)}${diameter.includes("/") ? "F" : ""}-${finish.charAt(0).toUpperCase()}`,
    price: [3, 120],
  },
  {
    family: "Tuberías",
    group: "Tubos",
    unit: "MTR",
    options: [
      ["PVC presión", "PVC desagüe", "fierro galvanizado"],
      ["1/2", "3/4", "1", "1 1/2", "2", "3", "4", "6"],
    ],
    name: (material, diameter) => `Tubo de ${material} ${diameter}"`,
    sku: (material, diameter) =>
      `TUB-${material.charAt(4).toUpperCase()}-${digits(diameter)}${diameter.includes("/") ? "F" : ""}`,
    price: [3, 95],
  },
  {
    family: "Electricidad",
    group: "Cables",
    unit: "MTR",
    options: [
      ["THW", "NH-80", "vulcanizado"],
      ["8", "10", "12", "14", "16"],
      ["negro", "rojo", "azul", "verde"],
    ],
    name: (type, gauge, colour) => `Cable ${type} ${gauge} AWG ${colour}`,
    sku: (type, gauge, colour) => `CAB-${type.charAt(0).toUpperCase()}${gauge}-${colour.charAt(0).toUpperCase()}`,
    price: [1.2, 18],
  },
  {
    family: "Pinturas",
    group: "Esmaltes",
    unit: "GLL",
    options: [
      ["sintético", "al agua", "epóxico"],
      ["blanco", "negro", "rojo", "azul", "gris", "amarillo"],
    ],
    name: (type, colour) => `Esmalte ${type} ${colour}`,
    sku: (type, colour) => `ESM-${type.charAt(0).toUpperCase()}-${colour.slice(0, 3).toUpperCase()}`,
    price: [35, 160],
  },
  {
    family: "Lubricantes",
    group: "Aceites y grasas",
    unit: "LTR",
    options: [
      ["hidráulico", "para engranajes", "para compresor"],
      ["32", "46", "68", "100", "150", "220"],
    ],
    name: (use, viscosity) => `Aceite ${use} ISO ${viscosity}`,
    sku: (use, viscosity) => `ACE-${use.slice(-3).toUpperCase()}-${viscosity}`,
    price: [14, 75],
  },
  {
    family: "Soldadura",
    group: "Electrodos",
    unit: "KGM",
    options: [
      ["6011", "6013", "7018", "308L"],
      ["3/32", "1/8", "5/32"],
    ],
    name: (type, diameter) => `Electrodo ${type} de ${diameter}"`,
    sku: (type, diameter) => `ELE-${type}-${digits(diameter)}`,
    price: [13, 88],
  },
  {
    family: "Servicios",
    group: "Taller",
    unit: "ZZ",
    options: [
      ["Prensado de manguera", "Corte a medida", "Rectificado de eje"],
      ["simple", "doble"],
    ],
    name: (service, type) => `${service} ${type}`,
    sku: (service, type) => `SER-${service.slice(0, 3).toUpperCase()}-${type.charAt(0).toUpperCase()}`,
    price: [10, 180],
  },
];

export interface SampleProduct {
  family: string;
  group: string;
  brand: string;
  unit: UnitCode;
  name: string;
  sku: string | null;
  previousCode: string | null;
  barcode: string | null;
  listPrice: string | null;
  minPrice: string | null;
  active: boolean;
}

/** The same numbers on every run, from 0 to 1. */
export function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const combinations = (options: Kind["options"]): string[][] =>
  options.reduce<string[][]>((rows, values) => rows.flatMap((row) => values.map((value) => [...row, value])), [[]]);

/** `count` products of every kind, as mixed as in a shop that has added them for years. */
export function sampleProducts(count: number): SampleProduct[] {
  const random = randomFrom(1);
  const all = KINDS.flatMap((kind) =>
    combinations(kind.options).flatMap((options) => BRANDS.map((brand) => ({ kind, options, brand, at: random() }))),
  );
  if (count > all.length) throw new Error(`There are only ${all.length} sample products`);
  return all
    .sort((a, b) => a.at - b.at)
    .slice(0, count)
    .map(({ kind, options, brand }, index) => {
      const [lowest, highest] = kind.price;
      // Most are cheap, as in a real shop.
      const price = lowest + (highest - lowest) * random() ** 3;
      const priced = random() > 0.02;
      return {
        family: kind.family,
        group: kind.group,
        brand,
        unit: kind.unit,
        name: `${kind.name(...options)} ${brand}`,
        sku: random() > 0.05 ? `${kind.sku(...options)}-${brand.slice(0, 3).toUpperCase()}` : null,
        previousCode: random() > 0.7 ? `ANT-${String(index + 1).padStart(5, "0")}` : null,
        // 2...: the numbers that a shop may use for its own labels.
        barcode: random() > 0.4 ? `29${String(index + 1).padStart(11, "0")}` : null,
        listPrice: priced ? price.toFixed(2) : null,
        minPrice: priced && random() > 0.5 ? (price * 0.9).toFixed(2) : null,
        active: random() > 0.03,
      };
    });
}
