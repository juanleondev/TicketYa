import type { CompanionClaimResponse, CompanionInfo, VoucherResponse } from "@ticketya/shared";
import { companionClaimRequestSchema, voucherIdParamSchema, voucherUploadFormSchema } from "@ticketya/shared";
import { Hono } from "hono";
import { validate } from "../lib/validator";
import { requireCompanion } from "../middleware/companion";
import { claimPairing, getCompanionInfo, revokeCompanionLink } from "../services/companion";
import { storeVoucher } from "../services/vouchers";
import type { AppEnv } from "../types";

/** `/api/v1/companion/*`: the phone linked to a register (`Authorization: Bearer <companionToken>`). */
export const companionRoutes = new Hono<AppEnv>()
  .post("/claim", validate("json", companionClaimRequestSchema), async (c) => {
    const body: CompanionClaimResponse = await claimPairing(c.get("db"), c.req.valid("json").code);
    return c.json(body, 201);
  })
  .get("/me", requireCompanion, async (c) => {
    const body: CompanionInfo = await getCompanionInfo(c.get("db"), {
      tenantId: c.get("tenantId"),
      registerId: c.get("registerId"),
      expiresAt: c.get("companionExpiresAt"),
    });
    return c.json(body);
  })
  .delete("/me", requireCompanion, async (c) => {
    await revokeCompanionLink(c.get("db"), c.get("tenantId"), c.get("companionLinkId"));
    return c.body(null, 204);
  })
  .put(
    "/vouchers/:id",
    requireCompanion,
    validate("param", voucherIdParamSchema),
    validate("form", voucherUploadFormSchema),
    async (c) => {
      const voucher = await storeVoucher(c.env, c.get("db"), {
        tenantId: c.get("tenantId"),
        registerId: c.get("registerId"),
        id: c.req.valid("param").id,
        source: "phone",
        file: c.req.valid("form").file,
      });
      const body: VoucherResponse = { voucher };
      return c.json(body);
    },
  );
