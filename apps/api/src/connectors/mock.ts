import type { ProductInput, RestApiConnectorConfig } from "@ticketya/shared";
import type { CatalogProvider } from "./types";

/**
 * Deterministic hardware-store catalog used until the real store provider is
 * available. The same `revision` always yields the same products; about 5%
 * of the prices change with each revision so incremental syncs are visible,
 * and a few products are inactive.
 */

export const MOCK_CATALOG_SIZE = 300;
const SEED = 20_261_202;

interface Template {
  category: string;
  code: string;
  name: string;
  variants: string[];
  brands: string[];
  unit: string;
  /** Price range in céntimos for the cheapest variant; later variants cost more. */
  price: [number, number];
  description?: string;
}

const TEMPLATES: Template[] = [
  {
    category: "Plumbing",
    code: "PLB",
    name: "PVC pipe",
    variants: ["1/2 in x 5 m", "3/4 in x 5 m", "1 in x 5 m", "2 in x 3 m", "4 in x 3 m"],
    brands: ["Pavco", "Nicoll"],
    unit: "unit",
    price: [890, 1490],
    description: "Pressure pipe for cold water lines",
  },
  {
    category: "Plumbing",
    code: "PLB",
    name: "PVC elbow 90°",
    variants: ["1/2 in", "3/4 in", "1 in", "2 in"],
    brands: ["Pavco", "Nicoll"],
    unit: "unit",
    price: [80, 150],
  },
  {
    category: "Plumbing",
    code: "PLB",
    name: "PVC tee",
    variants: ["1/2 in", "3/4 in", "1 in"],
    brands: ["Pavco"],
    unit: "unit",
    price: [120, 200],
  },
  {
    category: "Plumbing",
    code: "PLB",
    name: "Ball valve",
    variants: ["1/2 in", "3/4 in", "1 in"],
    brands: ["Vainsa", "Helvex"],
    unit: "unit",
    price: [1590, 2490],
  },
  {
    category: "Plumbing",
    code: "PLB",
    name: "Kitchen faucet",
    variants: ["single handle", "wall mounted", "pull-out spray"],
    brands: ["Vainsa", "Helvex", "Trébol"],
    unit: "unit",
    price: [4990, 8990],
    description: "Chrome finish kitchen tap",
  },
  {
    category: "Plumbing",
    code: "PLB",
    name: "Bathroom sink faucet",
    variants: ["single lever", "two handle"],
    brands: ["Vainsa", "Trébol"],
    unit: "unit",
    price: [3990, 6990],
  },
  {
    category: "Plumbing",
    code: "PLB",
    name: "Thread seal tape",
    variants: ["1/2 in x 10 m", "3/4 in x 15 m"],
    brands: ["Pavco", "3M"],
    unit: "unit",
    price: [150, 250],
  },
  {
    category: "Plumbing",
    code: "PLB",
    name: "PVC cement",
    variants: ["1/32 gal", "1/16 gal", "1/4 gal"],
    brands: ["Oatey", "Pavco"],
    unit: "unit",
    price: [690, 1290],
  },
  {
    category: "Plumbing",
    code: "PLB",
    name: "Flexible water hose",
    variants: ["1/2 in x 40 cm", "1/2 in x 60 cm"],
    brands: ["Vainsa"],
    unit: "unit",
    price: [1190, 1590],
  },
  {
    category: "Plumbing",
    code: "PLB",
    name: "Toilet fill valve",
    variants: ["universal"],
    brands: ["Fluidmaster", "Vainsa"],
    unit: "unit",
    price: [2290, 2990],
  },
  {
    category: "Plumbing",
    code: "PLB",
    name: "PVC reducer bushing",
    variants: ["3/4 to 1/2 in", "1 to 3/4 in"],
    brands: ["Pavco", "Nicoll"],
    unit: "unit",
    price: [90, 160],
  },
  {
    category: "Electrical",
    code: "ELE",
    name: "THW copper wire",
    variants: ["14 AWG", "12 AWG", "10 AWG", "8 AWG"],
    brands: ["Indeco", "Celsa"],
    unit: "m",
    price: [190, 290],
    description: "Solid copper building wire sold by the meter",
  },
  {
    category: "Electrical",
    code: "ELE",
    name: "Circuit breaker",
    variants: ["2x16A", "2x20A", "2x32A", "2x40A"],
    brands: ["Schneider", "Bticino", "Siemens"],
    unit: "unit",
    price: [2490, 3490],
  },
  {
    category: "Electrical",
    code: "ELE",
    name: "Wall switch",
    variants: ["single", "double", "triple"],
    brands: ["Bticino", "Schneider"],
    unit: "unit",
    price: [890, 1490],
  },
  {
    category: "Electrical",
    code: "ELE",
    name: "Double outlet",
    variants: ["with ground", "without ground"],
    brands: ["Bticino", "Schneider"],
    unit: "unit",
    price: [990, 1390],
  },
  {
    category: "Electrical",
    code: "ELE",
    name: "LED bulb",
    variants: ["9 W", "12 W", "15 W", "18 W"],
    brands: ["Philips", "Osram"],
    unit: "unit",
    price: [690, 1290],
    description: "E27 base, cool white light",
  },
  {
    category: "Electrical",
    code: "ELE",
    name: "Electrical tape",
    variants: ["black 19 mm x 10 m", "black 19 mm x 20 m"],
    brands: ["3M", "Tekno"],
    unit: "unit",
    price: [250, 590],
  },
  {
    category: "Electrical",
    code: "ELE",
    name: "Extension cord",
    variants: ["3 m", "5 m", "10 m"],
    brands: ["Tekno", "Bticino"],
    unit: "unit",
    price: [1590, 3990],
  },
  {
    category: "Electrical",
    code: "ELE",
    name: "Flexible conduit",
    variants: ["3/4 in x 25 m", "1 in x 25 m"],
    brands: ["Pavco"],
    unit: "unit",
    price: [3490, 4990],
  },
  {
    category: "Electrical",
    code: "ELE",
    name: "Ceiling light fixture",
    variants: ["round", "square"],
    brands: ["Philips", "Osram"],
    unit: "unit",
    price: [2990, 4990],
  },
  {
    category: "Tools",
    code: "TLS",
    name: "Claw hammer",
    variants: ["16 oz", "20 oz"],
    brands: ["Stanley", "Truper"],
    unit: "unit",
    price: [2990, 4590],
    description: "Fiberglass handle",
  },
  {
    category: "Tools",
    code: "TLS",
    name: "Screwdriver set",
    variants: ["6 pcs", "10 pcs"],
    brands: ["Stanley", "Truper"],
    unit: "set",
    price: [2490, 4990],
  },
  {
    category: "Tools",
    code: "TLS",
    name: "Adjustable wrench",
    variants: ["8 in", "10 in", "12 in"],
    brands: ["Stanley", "Bahco"],
    unit: "unit",
    price: [2990, 5490],
  },
  {
    category: "Tools",
    code: "TLS",
    name: "Measuring tape",
    variants: ["5 m", "8 m"],
    brands: ["Stanley", "Truper"],
    unit: "unit",
    price: [1590, 2990],
  },
  {
    category: "Tools",
    code: "TLS",
    name: "Combination pliers",
    variants: ["7 in", "8 in"],
    brands: ["Stanley", "Truper"],
    unit: "unit",
    price: [2290, 3290],
  },
  {
    category: "Tools",
    code: "TLS",
    name: "Hacksaw",
    variants: ["12 in"],
    brands: ["Stanley", "Bahco"],
    unit: "unit",
    price: [2990, 3990],
  },
  {
    category: "Tools",
    code: "TLS",
    name: "Masonry drill bit set",
    variants: ["5 pcs", "8 pcs"],
    brands: ["Bosch", "DeWalt"],
    unit: "set",
    price: [2490, 4990],
  },
  {
    category: "Tools",
    code: "TLS",
    name: "Cordless drill",
    variants: ["12 V", "18 V", "20 V"],
    brands: ["Bosch", "DeWalt", "Makita"],
    unit: "unit",
    price: [24900, 45900],
    description: "Battery and charger included",
  },
  {
    category: "Tools",
    code: "TLS",
    name: "Angle grinder",
    variants: ["4 1/2 in", "7 in"],
    brands: ["Bosch", "DeWalt", "Makita"],
    unit: "unit",
    price: [18900, 32900],
  },
  {
    category: "Tools",
    code: "TLS",
    name: "Utility knife",
    variants: ["18 mm"],
    brands: ["Stanley", "Truper"],
    unit: "unit",
    price: [890, 1590],
  },
  {
    category: "Tools",
    code: "TLS",
    name: "Spirit level",
    variants: ["12 in", "24 in"],
    brands: ["Stanley", "Truper"],
    unit: "unit",
    price: [1990, 3990],
  },
  {
    category: "Tools",
    code: "TLS",
    name: "Pipe wrench",
    variants: ["10 in", "14 in"],
    brands: ["Stanley", "Truper"],
    unit: "unit",
    price: [3490, 5990],
  },
  {
    category: "Fasteners",
    code: "FST",
    name: "Wood screw box 100",
    variants: ["8 x 1 in", "8 x 1 1/2 in", "10 x 2 in"],
    brands: ["Fixser"],
    unit: "box",
    price: [690, 1290],
  },
  {
    category: "Fasteners",
    code: "FST",
    name: "Drywall screw box 100",
    variants: ["6 x 1 in", "6 x 1 1/4 in"],
    brands: ["Fixser"],
    unit: "box",
    price: [590, 890],
  },
  {
    category: "Fasteners",
    code: "FST",
    name: "Concrete nail",
    variants: ["2 in", "2 1/2 in", "3 in"],
    brands: ["Prodac"],
    unit: "kg",
    price: [890, 1190],
  },
  {
    category: "Fasteners",
    code: "FST",
    name: "Wire nail",
    variants: ["1 in", "2 in", "3 in", "4 in"],
    brands: ["Prodac"],
    unit: "kg",
    price: [590, 790],
  },
  {
    category: "Fasteners",
    code: "FST",
    name: "Wall anchor bag 50",
    variants: ["1/4 in", "5/16 in", "3/8 in"],
    brands: ["Fischer", "Fixser"],
    unit: "bag",
    price: [390, 790],
  },
  {
    category: "Fasteners",
    code: "FST",
    name: "Hex bolt with nut",
    variants: ["1/4 x 1 in", "3/8 x 2 in", "1/2 x 3 in"],
    brands: ["Fixser"],
    unit: "unit",
    price: [30, 120],
  },
  {
    category: "Paint",
    code: "PNT",
    name: "Latex wall paint",
    variants: ["white 1 gal", "white 4 gal", "ivory 1 gal", "light grey 1 gal", "sky blue 1 gal"],
    brands: ["CPP", "Vencedor", "Tekno"],
    unit: "unit",
    price: [3990, 13990],
    description: "Matte finish for interior walls",
  },
  {
    category: "Paint",
    code: "PNT",
    name: "Synthetic enamel",
    variants: ["black 1/4 gal", "white 1/4 gal", "red 1/4 gal"],
    brands: ["CPP", "Tekno"],
    unit: "unit",
    price: [1990, 2590],
  },
  {
    category: "Paint",
    code: "PNT",
    name: "Paint roller",
    variants: ["9 in", "4 in"],
    brands: ["Truper", "Tumi"],
    unit: "unit",
    price: [990, 1990],
  },
  {
    category: "Paint",
    code: "PNT",
    name: "Paint brush",
    variants: ["1 in", "2 in", "3 in", "4 in"],
    brands: ["Tumi", "Truper"],
    unit: "unit",
    price: [290, 990],
  },
  {
    category: "Paint",
    code: "PNT",
    name: "Paint thinner",
    variants: ["1 L", "1 gal"],
    brands: ["CPP", "Tekno"],
    unit: "unit",
    price: [890, 2490],
  },
  {
    category: "Paint",
    code: "PNT",
    name: "Sandpaper sheet",
    variants: ["grit 80", "grit 120", "grit 220"],
    brands: ["3M", "Norton"],
    unit: "unit",
    price: [150, 250],
  },
  {
    category: "Paint",
    code: "PNT",
    name: "Wall putty",
    variants: ["1 gal", "5 gal"],
    brands: ["CPP", "Vencedor"],
    unit: "unit",
    price: [2290, 8990],
  },
  {
    category: "Paint",
    code: "PNT",
    name: "Masking tape",
    variants: ["18 mm", "24 mm", "48 mm"],
    brands: ["3M", "Tekno"],
    unit: "unit",
    price: [290, 690],
  },
  {
    category: "Construction",
    code: "CON",
    name: "Portland cement type I",
    variants: ["42.5 kg bag"],
    brands: ["Sol", "Andino", "Inka"],
    unit: "bag",
    price: [2890, 3190],
  },
  {
    category: "Construction",
    code: "CON",
    name: "Corrugated rebar",
    variants: ["3/8 in x 9 m", "1/2 in x 9 m", "5/8 in x 9 m"],
    brands: ["Aceros Arequipa", "Siderperu"],
    unit: "unit",
    price: [2690, 6990],
  },
  {
    category: "Construction",
    code: "CON",
    name: "Tile adhesive",
    variants: ["25 kg bag"],
    brands: ["Celima", "Chema"],
    unit: "bag",
    price: [2190, 2690],
  },
  {
    category: "Construction",
    code: "CON",
    name: "Gypsum plaster",
    variants: ["20 kg bag"],
    brands: ["Chema"],
    unit: "bag",
    price: [1490, 1890],
  },
  {
    category: "Construction",
    code: "CON",
    name: "Annealed tie wire",
    variants: ["No. 16"],
    brands: ["Prodac", "Aceros Arequipa"],
    unit: "kg",
    price: [690, 890],
  },
  {
    category: "Construction",
    code: "CON",
    name: "Waterproofing additive",
    variants: ["1 gal", "5 gal"],
    brands: ["Chema", "Sika"],
    unit: "unit",
    price: [2490, 9990],
  },
  {
    category: "Garden",
    code: "GRD",
    name: "Garden hose",
    variants: ["1/2 in x 15 m", "1/2 in x 25 m"],
    brands: ["Truper", "Tramontina"],
    unit: "unit",
    price: [3990, 6490],
  },
  {
    category: "Garden",
    code: "GRD",
    name: "Hose spray nozzle",
    variants: ["7 patterns"],
    brands: ["Truper", "Tramontina"],
    unit: "unit",
    price: [1490, 2290],
  },
  {
    category: "Garden",
    code: "GRD",
    name: "Round point shovel",
    variants: ["long handle"],
    brands: ["Truper", "Tramontina"],
    unit: "unit",
    price: [3490, 4990],
  },
  {
    category: "Garden",
    code: "GRD",
    name: "Leaf rake",
    variants: ["22 teeth"],
    brands: ["Truper"],
    unit: "unit",
    price: [1990, 2590],
  },
  {
    category: "Garden",
    code: "GRD",
    name: "Wheelbarrow",
    variants: ["90 L", "120 L"],
    brands: ["Truper", "Tramontina"],
    unit: "unit",
    price: [17900, 24900],
  },
  {
    category: "Garden",
    code: "GRD",
    name: "Pruning shears",
    variants: ["8 in"],
    brands: ["Truper", "Tramontina"],
    unit: "unit",
    price: [2490, 3490],
  },
  {
    category: "Safety",
    code: "SAF",
    name: "Work gloves",
    variants: ["nitrile coated", "leather"],
    brands: ["3M", "Steelpro"],
    unit: "pair",
    price: [690, 1990],
  },
  {
    category: "Safety",
    code: "SAF",
    name: "Safety glasses",
    variants: ["clear", "tinted"],
    brands: ["3M", "Steelpro"],
    unit: "unit",
    price: [890, 1490],
  },
  {
    category: "Safety",
    code: "SAF",
    name: "N95 respirator mask",
    variants: ["box 10"],
    brands: ["3M"],
    unit: "box",
    price: [3990, 4990],
  },
  {
    category: "Safety",
    code: "SAF",
    name: "Hard hat",
    variants: ["white", "yellow"],
    brands: ["3M", "Steelpro"],
    unit: "unit",
    price: [1990, 2990],
  },
  {
    category: "Locks",
    code: "LCK",
    name: "Brass padlock",
    variants: ["30 mm", "40 mm", "50 mm"],
    brands: ["Yale", "Forte", "Cantol"],
    unit: "unit",
    price: [1490, 4990],
  },
  {
    category: "Locks",
    code: "LCK",
    name: "Door knob set",
    variants: ["entry", "privacy", "passage"],
    brands: ["Yale", "Forte"],
    unit: "set",
    price: [3990, 7990],
  },
  {
    category: "Locks",
    code: "LCK",
    name: "Steel hinge pair",
    variants: ["3 in", "4 in"],
    brands: ["Forte", "Cantol"],
    unit: "pair",
    price: [490, 990],
  },
];

/** mulberry32: small, fast, seedable PRNG. */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Valid EAN-13 for a 12-digit body (GS1 Peru prefix 775). */
export function ean13(body12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body12[i]) * (i % 2 === 0 ? 1 : 3);
  return `${body12}${(10 - (sum % 10)) % 10}`;
}

/** Rounds to a price ending in .90 or .50 like shelf prices. */
function shelfPrice(cents: number): number {
  const soles = Math.max(1, Math.round(cents / 100));
  return cents < 300 ? Math.max(10, Math.round(cents / 10) * 10) : soles * 100 - 10;
}

interface BaseProduct extends ProductInput {
  /** Varies with the connector revision. */
  volatile: boolean;
}

function buildBaseCatalog(): BaseProduct[] {
  const random = createRandom(SEED);
  const products: BaseProduct[] = [];
  const perCode = new Map<string, number>();

  const combos: Array<{ template: Template; variantIndex: number; brand: string }> = [];
  for (const template of TEMPLATES) {
    template.variants.forEach((_, variantIndex) => {
      for (const brand of template.brands) combos.push({ template, variantIndex, brand });
    });
  }

  for (const { template, variantIndex, brand } of combos) {
    if (products.length >= MOCK_CATALOG_SIZE) break;
    const index = products.length;
    const sequence = (perCode.get(template.code) ?? 0) + 1;
    perCode.set(template.code, sequence);

    const [min, max] = template.price;
    const base = min + random() * (max - min);
    const price = shelfPrice(base * (1 + variantIndex * 0.35));
    const barcode = ean13(`775${String(100_000_000 + Math.floor(random() * 899_999_999)).slice(0, 9)}`);
    const variant = template.variants[variantIndex] ?? "";

    products.push({
      externalId: `MOCK-${String(index + 1).padStart(4, "0")}`,
      sku: `${template.code}-${String(sequence).padStart(4, "0")}`,
      barcode,
      name: `${template.name} ${variant}`.trim(),
      description: template.description ?? null,
      brand,
      category: template.category,
      unit: template.unit,
      price,
      // About 3% of the catalog is discontinued but still listed by the source.
      active: random() >= 0.03,
      sourceUpdatedAt: null,
      volatile: random() < 0.05,
    });
  }
  return products;
}

let baseCatalog: BaseProduct[] | undefined;

/** The mock catalog for a connector revision. Pure: same revision, same output. */
export function mockCatalog(revision: number): ProductInput[] {
  baseCatalog ??= buildBaseCatalog();
  // Cycles through +0%, +5%, +10%, +15% so prices also come back down.
  const factor = 1 + (revision % 4) * 0.05;
  return baseCatalog.map(({ volatile, ...product }) => ({
    ...product,
    price: volatile ? shelfPrice(product.price * factor) : product.price,
  }));
}

export const mockCatalogProvider: CatalogProvider = {
  async fetchProducts(config: RestApiConnectorConfig) {
    return mockCatalog(config.revision);
  },
};
