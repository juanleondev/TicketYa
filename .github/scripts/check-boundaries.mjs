// Fails when TicketYa and the ERP import each other (docs/ERP.md, section 3). Checks the
// dependencies in each package.json and every import, including relative paths and `import()`.
//
//   node .github/scripts/check-boundaries.mjs [root]
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

/** Packages both products may use. They may only use each other. Anything else is TicketYa's or the ERP's. */
const SHARED = ["config", "contracts", "search", "shared"];

const sideOf = (folder) => (SHARED.includes(folder) ? "shared" : folder.startsWith("erp-") ? "ERP" : "TicketYa");
const allowed = (from, to) => to === "shared" || from === to;

const root = resolve(process.argv[2] ?? ".");
// Tracked files and new ones that are not ignored.
const files = execFileSync("git", ["ls-files", "-z", "-co", "--exclude-standard", "apps", "packages"], {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
})
  .split("\0")
  .filter((file) => file && existsSync(join(root, file)));

/** `apps/api/src/x.ts` → `api`. */
const folderOf = (path) => /^(?:apps|packages)\/([^/]+)/.exec(path)?.[1];

const folderByName = new Map();
for (const file of files.filter((file) => /^(apps|packages)\/[^/]+\/package\.json$/.test(file))) {
  folderByName.set(JSON.parse(readFileSync(join(root, file), "utf8")).name, folderOf(file));
}

/** Workspace folder an import points to, if any. */
function targetOf(file, specifier) {
  if (specifier.startsWith(".")) return folderOf(relative(root, resolve(root, dirname(file), specifier)));
  const name = specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");
  return folderByName.get(name);
}

function importsOf(file) {
  const text = readFileSync(join(root, file), "utf8");
  if (/\.[cm]?[jt]sx?$/.test(file)) return ts.preProcessFile(text, true, true).importedFiles.map((i) => i.fileName);
  if (file.endsWith(".css"))
    return [...text.matchAll(/@(?:import|source|reference|plugin|config)\s+["']([^"']+)/g)].map((m) => m[1]);
  if (/\/tsconfig[^/]*\.json$/.test(file)) {
    const { config } = ts.parseConfigFileTextToJson(file, text);
    return [config?.extends, ...Object.values(config?.compilerOptions?.paths ?? {})].flat().filter(Boolean);
  }
  if (file.endsWith("/package.json")) {
    const { dependencies, devDependencies, peerDependencies, optionalDependencies } = JSON.parse(text);
    return Object.keys({ ...dependencies, ...devDependencies, ...peerDependencies, ...optionalDependencies });
  }
  return [];
}

const errors = [];
for (const file of files) {
  const from = folderOf(file);
  for (const specifier of importsOf(file)) {
    const to = targetOf(file, specifier);
    if (!to || to === from || allowed(sideOf(from), sideOf(to))) continue;
    errors.push(`${file}: "${specifier}" (${sideOf(from)} → ${sideOf(to)})`);
  }
}

if (errors.length > 0) {
  console.error(`Forbidden imports between TicketYa and the ERP (docs/ERP.md, section 3):\n  ${errors.join("\n  ")}`);
  process.exit(1);
}
console.log(`Boundaries: ${files.length} files, no import between TicketYa and the ERP.`);
