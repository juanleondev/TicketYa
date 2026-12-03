import { newId, type ProductInput } from "@ticketya/shared";
import sql from "mssql";
import { pushBatch } from "./client";
import type { AgentConfig } from "./config";
import { mapRow } from "./map-row";
import { type AgentState, writeState } from "./state";

const BATCH_SIZE = 500;

export async function runSync(config: AgentConfig, state: AgentState, mode: "full" | "incremental") {
  const pool = await sql.connect({
    server: config.sqlserver.server,
    port: config.sqlserver.port,
    database: config.sqlserver.database,
    user: config.sqlserver.user,
    password: config.sqlserver.password,
    options: {
      encrypt: config.sqlserver.encrypt,
      trustServerCertificate: config.sqlserver.trustServerCertificate,
    },
  });

  try {
    const request = pool.request();
    let query = config.queries.full;
    if (mode === "incremental") {
      request.input("since", sql.DateTime2, new Date(state.lastIncrementalSince ?? 0));
      query = config.queries.incremental;
    }
    const { recordset } = await request.query(query);

    const products: ProductInput[] = [];
    let skipped = 0;
    for (const row of recordset) {
      try {
        products.push(mapRow(row));
      } catch (error) {
        skipped++;
        console.warn("Skipping invalid row", row, error);
      }
    }

    const runId = newId();
    // A full snapshot always sends at least one (possibly empty) final batch so
    // the server can close the run; an empty incremental run sends nothing.
    const sendEmptyFinal = mode === "full";
    const totalBatches = Math.max(Math.ceil(products.length / BATCH_SIZE), sendEmptyFinal ? 1 : 0);
    for (let index = 0; index < totalBatches; index++) {
      const chunk = products.slice(index * BATCH_SIZE, (index + 1) * BATCH_SIZE);
      // The server finalizes the run once all `totalBatches` were processed, in any order.
      await pushBatch(config, { mode, runId, index, final: index === totalBatches - 1, totalBatches, products: chunk });
    }

    const maxUpdatedAt = products.reduce<string | null>(
      (max, p) => (p.sourceUpdatedAt && (!max || p.sourceUpdatedAt > max) ? p.sourceUpdatedAt : max),
      state.lastIncrementalSince,
    );
    const nextState: AgentState = {
      lastIncrementalSince: maxUpdatedAt,
      lastFullSyncDate: mode === "full" ? new Date().toLocaleDateString("en-CA") : state.lastFullSyncDate,
    };
    await writeState(config.statePath, nextState);
    console.log(`${mode} sync pushed ${products.length} products (${skipped} skipped)`);
    return nextState;
  } finally {
    await pool.close();
  }
}
