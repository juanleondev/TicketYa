import { z } from "zod";
import { productInputSchema } from "./product";

export const connectorTypeSchema = z.enum(["sqlserver_agent", "rest_api"]);
export type ConnectorType = z.infer<typeof connectorTypeSchema>;

/**
 * One batch of a catalog run. Queues neither keep order nor deliver exactly
 * once, so a run is finalized (and, in `full` mode, products missing from the
 * snapshot are soft-deleted) only once every batch `0..totalBatches-1` was
 * processed, whatever the order; a batch delivered twice is counted once.
 */
export const ingestBatchSchema = z
  .object({
    /** `full` batches let the server soft-delete products missing from the snapshot. */
    mode: z.enum(["incremental", "full"]),
    /** Groups the batches of one run so a `full` snapshot can be finalized. */
    runId: z.string().min(1),
    /** Position of the batch in its run, from 0. */
    index: z.number().int().nonnegative().max(100_000),
    /** Last batch of the run; it must carry `totalBatches`. */
    final: z.boolean().default(false),
    /** Number of batches of the run. Required on the final batch, optional on the others. */
    totalBatches: z.number().int().positive().max(100_001).optional(),
    products: z.array(productInputSchema).max(1000),
  })
  .superRefine((batch, ctx) => {
    if (batch.final && batch.totalBatches === undefined) {
      ctx.addIssue({ code: "custom", message: "The final batch must include totalBatches", path: ["totalBatches"] });
    }
    if (batch.totalBatches !== undefined && batch.index >= batch.totalBatches) {
      ctx.addIssue({ code: "custom", message: "index must be lower than totalBatches", path: ["index"] });
    }
  });
export type IngestBatch = z.infer<typeof ingestBatchSchema>;

/** `POST /api/v1/connectors/:connectorId/ingest` (202). */
export const ingestResponseSchema = z.object({ queued: z.number().int().nonnegative() });
export type IngestResponse = z.infer<typeof ingestResponseSchema>;

/** Soles per US dollar. The range catches typos such as `375`. */
export const usdRateSchema = z.number().min(1).max(20);

/**
 * JSON in `connector.config` of `rest_api` connectors. `revision` is bumped on
 * every sync; the mock provider uses it to vary some prices between runs.
 */
export const restApiConnectorConfigSchema = z.looseObject({
  provider: z.string().min(1),
  revision: z.number().int().nonnegative().default(0),
  /** How long a register waits for the live source before it shows the synced copy. */
  timeoutMs: z.number().int().min(500).max(10_000).optional(),
  /** Settings of the `susii` provider. */
  susii: z
    .object({
      businessId: z.string().min(1),
      /** API token, encrypted with `encryptSecret`. */
      token: z.string().min(1),
      authScheme: z.enum(["Token", "Bearer"]),
      /** Paths (`a.0.b`) of the sale price and the stock in a Susii product, picked by the admin. */
      priceField: z.string().min(1),
      stockField: z.string().min(1).nullable(),
      /** Soles per dollar for products priced in dollars; without it they are not sold. */
      usdRate: usdRateSchema.nullish(),
    })
    .optional(),
  /** What the last syncs of the `erp` provider left for the next one. Times in milliseconds. */
  erp: z
    .object({
      /** Where the next incremental sync starts, as the ERP gave it. */
      cursor: z.string().nullish(),
      /** Start of the last full copy, and of the last sync of any kind. */
      fullAt: z.number().nullish(),
      startedAt: z.number().nullish(),
      /** When the ERP last said that its catalog changed. */
      changedAt: z.number().nullish(),
    })
    .optional(),
});
export type RestApiConnectorConfig = z.infer<typeof restApiConnectorConfigSchema>;
