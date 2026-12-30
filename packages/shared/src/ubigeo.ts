import { UBIGEO_DATA } from "./ubigeo-data";

export interface District {
  /** Six digits, INEI: `150122`. */
  code: string;
  name: string;
  province: string;
  department: string;
}

/** Lower case and without accents, to compare what people type. */
const normalize = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function parse(): Map<string, District> {
  const districts = new Map<string, District>();
  let department = "";
  for (const line of UBIGEO_DATA.trim().split("\n")) {
    const [code = "", rest = ""] = line.split("=");
    if (code.length === 2) {
      department = rest;
      continue;
    }
    const [province = "", list = ""] = rest.split(":");
    for (const item of list.split("|")) {
      const district = { code: code + item.slice(0, 2), name: item.slice(2), province, department };
      districts.set(district.code, district);
    }
  }
  return districts;
}

const districts = parse();
const searchable = [...districts.values()].map((district) => ({
  district,
  name: normalize(district.name),
  text: normalize(`${district.name} ${district.province} ${district.department} ${district.code}`),
}));

export const findDistrict = (code: string): District | undefined => districts.get(code);

/** `Miraflores, Lima, Lima`. */
export const formatDistrict = ({ name, province, department }: District) => `${name}, ${province}, ${department}`;

/** The address with its district. A code we do not know is shown as it is. */
export function formatAddress({ address, ubigeo }: { address: string | null; ubigeo: string | null }): string | null {
  const district = ubigeo ? findDistrict(ubigeo) : undefined;
  const place = district ? formatDistrict(district) : ubigeo && `ubigeo ${ubigeo}`;
  // SUNAT's addresses already end with it: "AV. UNO 1, MIRAFLORES - LIMA - LIMA".
  if (address && place && normalize(address).endsWith(normalize(place))) return address;
  return [address, place].filter(Boolean).join(" · ") || null;
}

/** Districts with every word typed, or the start of it, in any order: "lima miraf". The closest names go first. */
export function searchDistricts(query: string, limit: number): District[] {
  const text = normalize(query);
  if (!text) return [];
  const words = text.split(" ");
  const first = words[0] ?? "";
  const rank = (name: string) => (name === text ? 0 : name === first ? 1 : name.startsWith(first) ? 2 : 3);
  return searchable
    .filter((entry) => words.every((word) => ` ${entry.text}`.includes(` ${word}`)))
    .map((entry) => ({ entry, rank: rank(entry.name) }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map(({ entry }) => entry.district);
}
