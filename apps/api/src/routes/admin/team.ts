import type { PaymentMethodResponse, PaymentMethodsResponse, SellerResponse, SellersResponse } from "@ticketya/shared";
import {
  createPaymentMethodRequestSchema,
  createSellerRequestSchema,
  setPinRequestSchema,
  updatePaymentMethodRequestSchema,
} from "@ticketya/shared";
import { Hono } from "hono";
import { validate } from "../../lib/validator";
import { createPaymentMethod, listPaymentMethods, updatePaymentMethod } from "../../services/payment-methods";
import { createSeller, listSellers, setSellerPin } from "../../services/team";
import type { AppEnv } from "../../types";

/** Organization members and their cashier PINs. */
export const sellerRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const body: SellersResponse = { sellers: await listSellers(c.get("db"), c.get("tenantId")) };
    return c.json(body);
  })
  .post("/", validate("json", createSellerRequestSchema), async (c) => {
    const { name, pin } = c.req.valid("json");
    const body: SellerResponse = { seller: await createSeller(c.get("db"), c.get("tenantId"), name, pin) };
    return c.json(body, 201);
  })
  .put("/:userId/pin", validate("json", setPinRequestSchema), async (c) => {
    const seller = await setSellerPin(
      c.get("db"),
      c.get("tenantId"),
      c.get("userId"),
      c.req.param("userId"),
      c.req.valid("json").pin,
    );
    const body: SellerResponse = { seller };
    return c.json(body);
  });

export const paymentMethodRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const body: PaymentMethodsResponse = {
      paymentMethods: await listPaymentMethods(c.get("db"), c.get("tenantId")),
    };
    return c.json(body);
  })
  .post("/", validate("json", createPaymentMethodRequestSchema), async (c) => {
    const body: PaymentMethodResponse = {
      paymentMethod: await createPaymentMethod(c.get("db"), c.get("tenantId"), c.req.valid("json")),
    };
    return c.json(body, 201);
  })
  .patch("/:id", validate("json", updatePaymentMethodRequestSchema), async (c) => {
    const body: PaymentMethodResponse = {
      paymentMethod: await updatePaymentMethod(c.get("db"), c.get("tenantId"), c.req.param("id"), c.req.valid("json")),
    };
    return c.json(body);
  });
