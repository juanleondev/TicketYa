import { HTTPException } from "hono/http-exception";

/** Throws a JSON `{ error }` response; messages users may see are in Spanish. */
export function fail(status: 400 | 401 | 403 | 404 | 409 | 422 | 429, message: string): never {
  throw new HTTPException(status, { message });
}

/** SQLite unique constraint violations surface as errors mentioning the columns. */
export function isUniqueViolation(error: unknown, column?: string): boolean {
  const message = String(error instanceof Error && error.cause ? `${error} ${error.cause}` : error);
  return message.includes("UNIQUE constraint failed") && (!column || message.includes(column));
}
