import { uuidv7 } from "uuidv7";

/**
 * Time-ordered IDs generated on the client so offline-created records can be
 * synced idempotently and still sort by creation time.
 */
export function newId(): string {
  return uuidv7();
}
