import { z } from "zod";
import { productInputSchema } from "./product";

export const connectorTypeSchema = z.enum(["sqlserver_agent", "rest_api"]);
export type ConnectorType = z.infer<typeof connectorTypeSchema>;

export const ingestBatchSchema = z.object({
  /** `full` batches let the server soft-delete products missing from the snapshot. */
  mode: z.enum(["incremental", "full"]),
  /** Groups the batches of one run so a `full` snapshot can be finalized. */
  runId: z.string().min(1),
  final: z.boolean().default(false),
  products: z.array(productInputSchema).max(1000),
});
export type IngestBatch = z.infer<typeof ingestBatchSchema>;
