import { zValidator } from "@hono/zod-validator";
import type { ValidationTargets } from "hono";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";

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
  return zValidator(target, schema, (result) => {
    if (!result.success) {
      throw new HTTPException(400, { message: validationMessage((result.error as { issues: Issue[] }).issues) });
    }
  });
}
