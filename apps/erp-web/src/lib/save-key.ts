import { useRef } from "react";

/**
 * `Idempotency-Key` of a save: the same while the same is sent again, so that repeating one whose
 * answer was lost does not register it twice.
 */
export function useSaveKey() {
  const last = useRef({ body: "", key: "" });
  return (json: unknown) => {
    const body = JSON.stringify(json);
    if (last.current.body !== body) last.current = { body, key: crypto.randomUUID() };
    return { headers: { "Idempotency-Key": last.current.key } };
  };
}
