/**
 * Reads SUNAT's answers, which are small and flat: it finds elements by their name, whatever their
 * prefix. It is not an XML parser, so do not use it for anything that contains itself.
 */

/** What is inside each element with that name, as it is written. */
export function elements(xml: string, name: string): string[] {
  const pattern = new RegExp(
    `<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?(?:/>|(?<!/)>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}\\s*>)`,
    "g",
  );
  return [...clean(xml).matchAll(pattern)].map(([, inner]) => inner ?? "");
}

/** The text of the first element with that name. Null if it is missing or empty. */
export function textOf(xml: string, name: string): string | null {
  const [inner] = elements(xml, name);
  return inner === undefined ? null : unescapeXml(inner.replace(/<[^>]*>/g, "")).trim() || null;
}

/** The texts of all of it, each one in its own line. */
export const plainText = (xml: string): string => unescapeXml(clean(xml).replace(/<[^>]*>/g, "\n"));

/** SUNAT writes some answers in ISO-8859-1 and says so in the first line. */
export function decodeXml(bytes: Uint8Array): string {
  const start = new TextDecoder("latin1").decode(bytes.subarray(0, 100));
  const encoding = /^[^<]*<\?xml[^>]*encoding=["']([\w-]+)["']/.exec(start)?.[1] ?? "utf-8";
  return new TextDecoder(/^(iso-8859-1|latin1|windows-1252)$/i.test(encoding) ? "latin1" : "utf-8").decode(bytes);
}

/** Without comments, and with CDATA as ordinary text. */
const clean = (xml: string) =>
  xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, text?: string) =>
    (text ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
  );

const NAMED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

const unescapeXml = (value: string) =>
  value.replace(/&(?:#(\d{1,6})|#x([\da-f]{1,5})|(\w+));/gi, (all, decimal, hex, name) => {
    if (name) return NAMED[name] ?? all;
    const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
