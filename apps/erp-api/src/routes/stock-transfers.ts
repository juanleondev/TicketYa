import { Hono } from "hono";
import { trySendSoon } from "../lib/send-queue";
import { inSnapshot } from "../lib/transaction";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import { type DespatchGuideResponse, transferGuideRequestSchema } from "../schemas/despatch-guides";
import { idParamSchema } from "../schemas/fields";
import {
  cancelTransferRequestSchema,
  receiveTransferRequestSchema,
  type SendTransferResponse,
  sendTransferRequestSchema,
  type TransferResponse,
  type TransfersResponse,
  transferListQuerySchema,
} from "../schemas/stock-transfers";
import {
  cancelTransfer,
  getTransfer,
  issueTransferGuide,
  listTransfers,
  receiveTransfer,
  sendTransfer,
} from "../services/stock-transfers";
import type { AppEnv } from "../types";

const idParam = validate("param", idParamSchema);
const canWrite = requireRole("warehouse");

/** Whoever works in one of its two branches reads a transfer. One sends, the other receives. */
export const stockTransferRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .get("/", validate("query", transferListQuerySchema), async (c) => {
    const body: TransfersResponse = await listTransfers(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("query"),
    );
    return c.json(body);
  })
  .get("/:id", idParam, async (c) => {
    const body: TransferResponse = {
      transfer: await inSnapshot(c.get("db"), (tx) =>
        getTransfer(tx, c.get("tenantId"), c.get("branches"), c.req.valid("param").id),
      ),
    };
    return c.json(body);
  })
  .post("/", canWrite, validate("json", sendTransferRequestSchema), async (c) => {
    const body = await write<SendTransferResponse>(c, (w) => sendTransfer(w, c.req.valid("json")), {
      requireKey: true,
    });
    const { guide } = body.transfer;
    if (guide) await trySendSoon(c.env, [{ tenantId: c.get("tenantId"), guideId: guide.id }]);
    return c.json(body, 201);
  })
  .post("/:id/guide", canWrite, idParam, validate("json", transferGuideRequestSchema), async (c) => {
    const body = await write<DespatchGuideResponse>(
      c,
      async (w) => ({ guide: await issueTransferGuide(w, c.req.valid("param").id, c.req.valid("json")) }),
      { requireKey: true },
    );
    await trySendSoon(c.env, [{ tenantId: c.get("tenantId"), guideId: body.guide.id }]);
    return c.json(body, 201);
  })
  .post("/:id/receive", canWrite, idParam, validate("json", receiveTransferRequestSchema), async (c) => {
    const body = await write<TransferResponse>(c, async (w) => ({
      transfer: await receiveTransfer(w, c.req.valid("param").id, c.req.valid("json")),
    }));
    return c.json(body);
  })
  .post("/:id/cancel", canWrite, idParam, validate("json", cancelTransferRequestSchema), async (c) => {
    const body = await write<TransferResponse>(c, async (w) => ({
      transfer: await cancelTransfer(w, c.req.valid("param").id, c.req.valid("json")),
    }));
    return c.json(body);
  });
