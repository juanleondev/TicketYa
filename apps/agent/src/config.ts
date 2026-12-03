import { readFile } from "node:fs/promises";
import { z } from "zod";

export const agentConfigSchema = z.object({
  apiUrl: z.url(),
  connectorId: z.string().min(1),
  token: z.string().min(1),
  intervalMinutes: z.number().int().min(1).max(1440).default(10),
  /** Local hour (0-23) at which a full snapshot is sent to detect deleted products. */
  fullSyncHour: z.number().int().min(0).max(23).default(2),
  sqlserver: z.object({
    server: z.string().min(1),
    port: z.number().int().default(1433),
    database: z.string().min(1),
    user: z.string().min(1),
    password: z.string(),
    encrypt: z.boolean().default(false),
    trustServerCertificate: z.boolean().default(true),
  }),
  /**
   * Queries must alias columns to the ProductInput field names
   * (externalId, name, price, ...). `incremental` receives an `@since` parameter.
   */
  queries: z.object({
    full: z.string().min(1),
    incremental: z.string().includes("@since"),
  }),
  statePath: z.string().default("./agent.state.json"),
});
export type AgentConfig = z.infer<typeof agentConfigSchema>;

export async function loadConfig(path: string): Promise<AgentConfig> {
  const raw = JSON.parse(await readFile(path, "utf8"));
  return agentConfigSchema.parse(raw);
}
