import { backup, restore } from "../src/backup";

// Used by .github/scripts/erp-backup.sh and by hand, following docs/erp/backups.md.
const [action, dir, flag] = process.argv.slice(2);
const variable = action === "restore" ? "ERP_RESTORE_DATABASE_URL" : "ERP_BACKUP_DATABASE_URL";
const url = process.env[variable];
if (!dir || !["create", "restore"].includes(action ?? "")) {
  console.error("Usage: tsx scripts/backup.ts create <folder> | restore <folder> [--create-roles]");
  process.exit(1);
}

try {
  if (!url || !URL.canParse(url) || new URL(url).hostname.split(".")[0]?.endsWith("-pooler")) {
    throw new Error(`Set ${variable} to a direct connection string (a valid URL, without "-pooler").`);
  }
  const start = performance.now();
  const lima = (time: string) => new Date(time).toLocaleString("es-PE", { timeZone: "America/Lima" });
  const seconds = () => Math.round((performance.now() - start) / 1000);
  if (action === "create") {
    const { tables, startedAt } = await backup(url, dir);
    console.log(`Backup of ${lima(startedAt)} (Lima): ${Object.keys(tables).length} tables, ${seconds()} s.`);
  } else {
    const { tables, startedAt } = await restore(url, dir, { createRoles: flag === "--create-roles" });
    console.log(
      `Restored the backup of ${lima(startedAt)} (Lima) in ${seconds()} s. The ${Object.keys(tables).length} tables match.
It started at ${new Date(startedAt).toISOString().slice(0, 19).replace("T", " ")} UTC: write it down for "After loading".`,
    );
  }
} catch (error) {
  // Never the whole error: it may carry the connection string. Nor the server, in CI's public log.
  const { message, code, address } = error as { message?: string; code?: string; address?: string };
  let text = message || code || "Unknown error";
  if (process.env.CI) {
    const host = url && URL.canParse(url) ? new URL(url).hostname : undefined;
    for (const name of [host, address]) if (name) text = text.replaceAll(name, "the server");
  }
  console.error(text);
  process.exit(1);
}
