import { loadConfig } from "./config";
import { readState } from "./state";
import { runSync } from "./sync";

const configPath = process.argv[2] ?? "./agent.config.json";
const config = await loadConfig(configPath);
let state = await readState(config.statePath);

async function tick() {
  const today = new Date().toLocaleDateString("en-CA");
  const needsFull =
    state.lastIncrementalSince === null ||
    (state.lastFullSyncDate !== today && new Date().getHours() >= config.fullSyncHour);
  try {
    state = await runSync(config, state, needsFull ? "full" : "incremental");
  } catch (error) {
    console.error("Sync failed", error);
  }
}

console.log(`TicketYa agent started for connector ${config.connectorId}`);
await tick();
setInterval(tick, config.intervalMinutes * 60_000);
