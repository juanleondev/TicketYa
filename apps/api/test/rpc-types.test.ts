import type {
  CashMovementResponse,
  CashMovementsResponse,
  CashSummaryResponse,
  ExportBatchResponse,
  PosBootstrapResponse,
  PosCashMovementsResponse,
  PosSaleNotesResponse,
  SaleNotesResponse,
  SettingsResponse,
} from "@ticketya/shared";
import { hc, type InferRequestType, type InferResponseType } from "hono/client";
import { describe, expectTypeOf, it } from "vitest";
import type { AppType } from "../src/app";

const client = hc<AppType>("https://app.test");

describe("AppType (Hono RPC)", () => {
  it("carries the admin, POS and file routes with their types", () => {
    expectTypeOf<
      InferResponseType<typeof client.api.v1.pos.bootstrap.$get, 200>
    >().toEqualTypeOf<PosBootstrapResponse>();
    expectTypeOf<
      InferResponseType<(typeof client.api.v1.pos)["sale-notes"]["$post"], 200>
    >().toEqualTypeOf<PosSaleNotesResponse>();
    expectTypeOf<
      InferResponseType<(typeof client.api.v1.pos)["cash-movements"]["$post"], 200>
    >().toEqualTypeOf<PosCashMovementsResponse>();
    expectTypeOf<InferRequestType<(typeof client.api.v1.pos)["cash-movements"]["$post"]>["json"]>().toHaveProperty(
      "cashMovements",
    );
    expectTypeOf<
      InferResponseType<typeof client.api.v1.admin.settings.$patch, 200>
    >().toEqualTypeOf<SettingsResponse>();
    expectTypeOf<
      InferResponseType<(typeof client.api.v1.admin)["cash-movements"]["$get"], 200>
    >().toEqualTypeOf<CashMovementsResponse>();
    expectTypeOf<
      InferResponseType<(typeof client.api.v1.admin)["cash-movements"]["summary"]["$get"], 200>
    >().toEqualTypeOf<CashSummaryResponse>();
    expectTypeOf<
      InferResponseType<(typeof client.api.v1.admin)["cash-movements"][":id"]["void"]["$post"], 200>
    >().toEqualTypeOf<CashMovementResponse>();
    expectTypeOf<
      InferResponseType<(typeof client.api.v1.admin)["sale-notes"]["$get"], 200>
    >().toEqualTypeOf<SaleNotesResponse>();
    expectTypeOf<
      InferResponseType<typeof client.api.v1.admin.exports.$post, 201>
    >().toEqualTypeOf<ExportBatchResponse>();
    expectTypeOf<InferRequestType<typeof client.api.v1.admin.exports.$post>["json"]>().toHaveProperty("from");
    expectTypeOf(client.api.v1.admin.exports[":id"].download.$get).toBeFunction();
    expectTypeOf(client.api.v1.admin.registers[":id"].activate.$post).toBeFunction();
    expectTypeOf(client.api.v1.admin.settings.logo.$post).toBeFunction();
    expectTypeOf(client.api.v1.files.logo.$get).toBeFunction();
    expectTypeOf(client.api.v1.connectors[":connectorId"].ingest.$post).toBeFunction();
  });
});
