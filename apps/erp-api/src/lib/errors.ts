import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

/** An answer we wrote ourselves; Hono throws `HTTPException`s of its own, in English. */
class ApiError extends HTTPException {
  details?: object;
}

/** Throws a JSON `{ error }` response; messages users may see are in Spanish. `details` go beside it, for the screen. */
export function fail(
  status: 400 | 401 | 403 | 404 | 409 | 412 | 422 | 429 | 503,
  message: string,
  details?: object,
): never {
  throw Object.assign(new ApiError(status, { message }), { details });
}

/** A refusal about amounts that will be the same however many times it is tried. */
export class AmountError extends ApiError {
  constructor(message: string) {
    super(409, { message });
  }
}

/** What we answered with `fail`, or undefined for any other error: a bug, or something that is down. */
export function refusalOf(error: unknown): string | undefined {
  return error instanceof ApiError && error.status < 500 ? error.message : undefined;
}

interface PostgresError extends Error {
  /** SQLSTATE, five characters. */
  code: string;
  constraint?: string;
}

/** The Postgres error inside an error thrown by a query, which Drizzle wraps. */
export function postgresError(error: unknown): PostgresError | undefined {
  for (let e = error; e instanceof Error; e = e.cause) {
    if ("severity" in e && "code" in e) return e as PostgresError;
  }
  return undefined;
}

/** A unique index rejected the row. Name the index, so another one is not mistaken for it. */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  const found = postgresError(error);
  return found?.code === "23505" && found.constraint === constraint;
}

/** For `.catch()` of a query: answers 409 with the message of the unique index that rejected the row. */
export function conflicts(messages: Record<string, string>): (error: unknown) => never {
  return (error) => {
    for (const [constraint, message] of Object.entries(messages)) {
      if (isUniqueViolation(error, constraint)) fail(409, message);
    }
    throw error;
  };
}

/** Another transaction holds the rows: deadlock, failed serialization, lock timeout. */
export const BUSY_CODES = new Set(["40P01", "40001", "55P03"]);
/** Values that passed the schema but do not fit the column: too long, out of range, bad UUID, NUL, bad date. */
const BAD_VALUE_CODES = new Set(["22001", "22003", "22P02", "22021", "22P05", "22007", "22008", "22009"]);

/** For the log. Drizzle's message has the query parameters and Postgres' detail has the row, so neither goes there. */
export function describeError(error: unknown): string {
  const postgres = postgresError(error);
  if (postgres) return `Postgres ${postgres.code} ${postgres.constraint ?? ""}`;
  const cause = error instanceof Error ? (error.cause ?? error) : error;
  return cause instanceof Error ? (cause.stack ?? cause.name) : "unknown error";
}

export function handleError(error: Error, c: Context): Response {
  if (error instanceof ApiError) return c.json({ ...error.details, error: error.message }, error.status);
  if (error instanceof HTTPException) return c.json({ error: "Datos inválidos." }, error.status);
  const postgres = postgresError(error);
  // The first write of a tenant without a company: every table references it.
  if (postgres?.code === "23503" && postgres.constraint?.endsWith("_tenant_id_company_tenant_id_fk")) {
    return c.json({ error: "Primero registra los datos de tu empresa." }, 409);
  }
  // Not the whole error: Drizzle's message has the query parameters and Postgres' detail has the
  // row, so customers and prices would end up in the logs.
  if (postgres) console.error(`Postgres ${postgres.code} ${postgres.constraint ?? ""}\n${postgres.stack}`);
  else console.error(error.cause ?? error);
  if (postgres && BUSY_CODES.has(postgres.code)) {
    return c.json({ error: "Otra operación está usando estos datos. Inténtalo de nuevo." }, 409);
  }
  if (postgres && BAD_VALUE_CODES.has(postgres.code)) return c.json({ error: "Datos inválidos." }, 400);
  return c.json({ error: "Error interno del servidor." }, 500);
}
