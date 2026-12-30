import { zValidator } from "@hono/zod-validator";
import type { ValidationTargets } from "hono";
import type { z } from "zod";
import { fail } from "./errors";

/** The content types Hono reads as JSON. */
const JSON_TYPE = /^\s*application\/([\w.-]+\+)?json\s*(;|$)/i;

interface Issue {
  path: PropertyKey[];
}

/** Spanish `{ error }` message naming the first invalid field. */
export function validationMessage(issues: readonly Issue[]): string {
  const path = issues[0]?.path.map(String).join(".");
  return path ? `Dato inválido en "${path}".` : "Datos inválidos.";
}

/**
 * `zValidator` that answers 400 `{ error }` (the contract's error body)
 * instead of the raw Zod error. Keeps the request types for Hono RPC.
 */
export function validate<T extends z.ZodType, Target extends keyof ValidationTargets>(target: Target, schema: T) {
  return zValidator(target, schema, (result, c) => {
    // Without the header Hono validates `{}`, and a search would ignore its filters.
    if (target === "json" && !JSON_TYPE.test(c.req.header("Content-Type") ?? "")) fail(400, validationMessage([]));
    if (!result.success) {
      fail(400, validationMessage((result.error as { issues: Issue[] }).issues));
    }
  });
}
