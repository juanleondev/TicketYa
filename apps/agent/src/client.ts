import type { IngestBatch } from "@ticketya/shared";
import type { AgentConfig } from "./config";

const MAX_ATTEMPTS = 5;

export async function pushBatch(config: AgentConfig, batch: IngestBatch): Promise<void> {
  const url = `${config.apiUrl}/v1/connectors/${config.connectorId}/ingest`;
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
      body: JSON.stringify(batch),
    });
    if (response.ok) return;

    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt >= MAX_ATTEMPTS) {
      throw new Error(`Ingest failed with ${response.status}: ${await response.text()}`);
    }
    await Bun.sleep(2 ** attempt * 1000);
  }
}
