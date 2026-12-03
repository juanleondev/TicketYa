/**
 * Offline numbering: each register owns its series, so the next number only
 * depends on what this device and the server already know. Candidates are
 * the device's stored last number, the highest local note of the series and
 * the server's `register.lastNumber` from bootstrap; missing ones are ignored.
 */
export function nextSaleNoteNumber(candidates: ReadonlyArray<number | null | undefined>): number {
  let last = 0;
  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isInteger(candidate) && candidate > last) last = candidate;
  }
  return last + 1;
}
