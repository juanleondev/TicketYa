/**
 * Writes XML that is already in canonical form (C14N 1.0): what is signed is the text itself, so no
 * parser or canonicalizer is needed. That holds because there are no comments, CDATA or
 * self-closing tags, attributes are sorted, and namespaces are declared only on the root.
 */
export type Child = string | false | null | undefined;

const escapeText = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r/g, "&#xD;");

const escapeAttribute = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;")
    .replace(/\t/g, "&#x9;")
    .replace(/\n/g, "&#xA;")
    .replace(/\r/g, "&#xD;");

/** An element that holds other elements. Children that are not a string are left out. */
export function el(name: string, ...children: Child[]): string {
  return `<${name}>${children.filter((child) => typeof child === "string").join("")}</${name}>`;
}

/** An element that holds text. Attributes must have no prefix. */
export function text(name: string, value: string, attributes: Record<string, string> = {}): string {
  const list = Object.keys(attributes)
    .sort()
    .map((key) => ` ${key}="${escapeAttribute(attributes[key] ?? "")}"`);
  return `<${name}${list.join("")}>${escapeText(value)}</${name}>`;
}

/** Namespace declarations in canonical order. The key `""` is the default namespace. */
export function namespaces(declarations: Record<string, string>): string {
  return Object.keys(declarations)
    .sort()
    .map((prefix) => ` ${prefix ? `xmlns:${prefix}` : "xmlns"}="${escapeAttribute(declarations[prefix] ?? "")}"`)
    .join("");
}
