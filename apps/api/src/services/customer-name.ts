import type { CustomerNameAnswer, CustomerNameRequest } from "@ticketya/contracts";
import type { Database } from "@ticketya/db";
import { findErpCustomerName } from "../connectors/erp-provider";
import type { Bindings } from "../types";
import { isErpAvailable } from "./erp-catalog";

/** The seller is typing it: after this, the name by hand is faster. */
const TIMEOUT_MS = 4000;

type Env = Pick<Bindings, "INGEST_QUEUE" | "ERP_CATALOG" | "ERP_SERVICE_SECRET">;

/** The name behind a RUC or DNI, from the ERP. `unavailable` too in a business without it. */
export async function findCustomerName(
  env: Env,
  db: Database,
  request: CustomerNameRequest,
): Promise<CustomerNameAnswer> {
  if (!(await isErpAvailable(env, db, request.tenantId))) return { status: "unavailable" };
  try {
    return await findErpCustomerName({ env }, request, TIMEOUT_MS);
  } catch (error) {
    // Only the kind of failure: the rest could carry the number or the name.
    const reason = error instanceof Error ? error.name : "unknown";
    console.error("The ERP did not look up a customer", { tenantId: request.tenantId, reason });
    return { status: "unavailable" };
  }
}
