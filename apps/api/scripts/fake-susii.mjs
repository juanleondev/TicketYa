// Stand-in for the Susii API, for local development only (the real one needs a store's account).
// Usage: node apps/api/scripts/fake-susii.mjs, with SUSII_API_URL=http://localhost:8799 in apps/api/.dev.vars.
// Token: "demo-token", business: 1. Control it while it runs:
//   curl -X POST 'localhost:8799/__control?reset=1'                       back to the starting catalog
//   curl -X POST 'localhost:8799/__control?delay=5000'                    answer slowly (0 = normal)
//   curl -X POST 'localhost:8799/__control?code=ROD-020&price=30.00'      change a price
//   curl -X POST 'localhost:8799/__control?code=ROD-020&stock=0'          change the stock
//   curl -X POST 'localhost:8799/__control?add=ROD-231&name=Bujia&price=38.00'   add a product
import { createServer } from "node:http";

const PORT = Number(process.env.PORT ?? 8799);

const startingCatalog = [
  ["ROD-014", "PR-1898", 'Plumilla limpiaparabrisas 14"', "STP", "9.00", 6],
  ["ROD-016", "PR-1899", 'Plumilla limpiaparabrisas 16"', "STP", "9.50", 5],
  ["ROD-018", "PR-1980", 'Plumilla limpiaparabrisas 18"', "STP", "10.50", 8],
  ["ROD-020", "PR-2041", 'Plumilla limpiaparabrisas 20"', "STP", "28.00", 3],
  ["ROD-104", "PR-3310", "Filtro de gasolina universal", "Bosch", "7.00", 14],
  ["ROD-105", "PR-3315", "Filtro de gasolina Aveo / Spark", "Bosch", "14.00", 4],
  ["ROD-117", "PR-3358", "Filtro de aire Sentra", "Genérico", "24.00", 2],
  ["ROD-118", "PR-3360", "Filtro de aire Elantra / Cerato", "Genérico", "26.00", 3],
  ["ROD-140", "PR-3402", "Filtro de aceite Yaris", "Bosch", "18.00", 11],
  ["ROD-201", "PR-4010", "Correa de distribución i10", "Gates", "68.00", 1],
  ["ROD-210", "PR-4055", "Cable de embrague Spark GT", "Genérico", "45.00", 2],
  ["ROD-305", "PR-5120", "Amortiguador delantero Sentra", "KYB", "189.00", 2],
  ["ROD-306", "PR-5121", "Amortiguador posterior Sentra", "KYB", "165.00", 2],
  ["ROD-330", "PR-5200", "Rótula inferior Aveo", "Genérico", "32.00", 4],
  ["ROD-410", "PR-6001", "Refrigerante verde 1 galón", "Vistony", "22.00", 9],
].map(([code, alias, name, brand, price, stock], i) => product(i + 1, code, alias, name, brand, price, stock));
// Priced in dollars: sold only when the connector has an exchange rate.
startingCatalog.push({
  ...product(99, "ROD-900", "PR-9001", "Rodaje soporte Aveo", "Wurtex", "4.00", 2),
  currency_code: "USD",
});

function product(id, code, alias, name, brand, price, stock) {
  return {
    id,
    code,
    alias,
    name,
    brand: { id, name: brand },
    currency_code: "PEN",
    buy_price: (Number(price) * 0.6).toFixed(4),
    selling_price: Number(price).toFixed(4),
    includes_tax: true,
    min_quantity: null,
    quantity: `${stock}.0000000000`,
    is_active: true,
  };
}

const plain = (text) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
let delay = 0;
let catalog = structuredClone(startingCatalog);

createServer(async (request, response) => {
  const url = new URL(request.url, `http://localhost:${PORT}`);
  const params = url.searchParams;
  const send = (status, body) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (url.pathname === "/__control" && request.method === "POST") {
    if (params.has("reset")) {
      delay = 0;
      catalog = structuredClone(startingCatalog);
    }
    if (params.has("delay")) delay = Number(params.get("delay"));
    const known = catalog.find((item) => item.code === params.get("code"));
    if (known && params.has("price")) known.selling_price = params.get("price");
    if (known && params.has("stock")) known.quantity = params.get("stock");
    if (params.has("add")) {
      const code = params.get("add");
      catalog.push(product(catalog.length + 1, code, code, params.get("name"), "NGK", params.get("price"), 12));
    }
    return send(200, { delay, products: catalog.length });
  }
  if (url.pathname !== "/products/products/") return send(404, { detail: "Not found." });
  await new Promise((resolve) => setTimeout(resolve, delay));
  if (request.headers.authorization !== "Token demo-token" || params.get("business") !== "1") {
    return send(401, { detail: "Invalid token." });
  }
  const words = plain(params.get("search") ?? "")
    .split(/\s+/)
    .filter(Boolean);
  const matches = catalog.filter(
    (item) =>
      words.every((word) => plain(`${item.code} ${item.alias} ${item.name}`).includes(word)) &&
      (!params.has("code") || item.code === params.get("code")),
  );
  const page = Number(params.get("page") ?? 1);
  const size = Math.min(Number(params.get("page_size") ?? 25), 100);
  // Searches skip the count and return one more row when there is another page.
  const counted = !params.has("search");
  send(200, {
    skipped_count: !counted,
    page_size: size,
    count: counted ? matches.length : null,
    results: matches.slice((page - 1) * size, page * size + (counted ? 0 : 1)),
  });
}).listen(PORT, () => console.log(`Fake Susii API on http://localhost:${PORT}`));
