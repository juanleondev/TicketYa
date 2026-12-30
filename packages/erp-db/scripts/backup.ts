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
  if (!url) throw new Error(`Set ${variable} to a direct connection string.`);
  const start = performance.now();
  const lima = (time: string) => new Date(time).toLocaleString("es-PE", { timeZone: "America/Lima" });
  const seconds = () => Math.round((performance.now() - start) / 1000);
  if (action === "create") {
    const { tables, startedAt } = await backup(url, dir);
    console.log(`Backup of ${lima(startedAt)} (Lima): ${Object.keys(tables).length} tables, ${seconds()} s.`);
  } else {
    const { tables, startedAt } = await restore(url, dir, { createRoles: flag === "--create-roles" });
    console.log(
      `Restored the backup of ${lima(startedAt)} (Lima) in ${seconds()} s. The ${Object.keys(tables).length} tables match.`,
    );
  }
} catch (error) {
  // Never the whole error: it may carry the connection string. Nor the server, in CI's public log.
  const { message, code } = error as { message?: string; code?: string };
  const text = message || code || "Unknown error";
  console.error(process.env.CI && url ? text.replaceAll(new URL(url).hostname, "the server") : text);
  process.exit(1);
}
