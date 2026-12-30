import { Client } from "pg";

export const LOCAL_DATABASE_URL = "postgres://erp:erp@127.0.0.1:5432/erp_dev";

export type Environment = "local" | "staging" | "production" | "preview";

const VARIABLES: Record<Environment, string> = {
  local: "ERP_DATABASE_URL",
  staging: "ERP_DATABASE_URL_STAGING",
  production: "ERP_DATABASE_URL_PRODUCTION",
  preview: "ERP_DATABASE_URL_PREVIEW",
};

/** The host `pg` connects to, which is not always the one of the URL: `?host=` wins. */
function hostOf(connectionString: string): string {
  return new Client({ connectionString }).host;
}

export function isLocalUrl(connectionString: string): boolean {
  return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostOf(connectionString));
}

/** Connection string of an environment, only ever from environment variables. */
export function databaseUrl(environment: Environment, env: Record<string, string | undefined> = process.env): string {
  const name = VARIABLES[environment];
  const url = env[name] || (environment === "local" ? LOCAL_DATABASE_URL : undefined);
  if (!url) throw new Error(`Set ${name} to the direct connection string of the ${environment} database.`);
  if (environment === "local") {
    if (!isLocalUrl(url)) throw new Error(`${name} must point to this machine.`);
    return url;
  }
  if (isLocalUrl(url)) throw new Error(`${name} points to this machine.`);
  if (hostOf(url).split(".")[0]?.endsWith("-pooler")) {
    throw new Error(`${name} is a pooled connection string; migrations need the direct one (without "-pooler").`);
  }
  if (environment === "preview") return url;
  const other = env[VARIABLES[environment === "staging" ? "production" : "staging"]];
  if (other && hostOf(other) === hostOf(url)) {
    throw new Error("Staging and production must be different Neon projects.");
  }
  return url;
}
