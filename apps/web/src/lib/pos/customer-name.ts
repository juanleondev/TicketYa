import { type PosCustomerNameRequest, posCustomerNameRequestSchema } from "@ticketya/shared";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { parseResponse, posApi } from "../api";
import type { CartCustomer } from "./cart";
import { useOnline } from "./hooks";

/** Longer than the server waits for the ERP. */
const REQUEST_TIMEOUT_MS = 6000;
/** A DNI is also the start of a RUC: the seller may still be typing. */
const TYPING_MS = 400;
const MAX_KNOWN = 200;

type Lookup = "idle" | "searching" | "not_found";

/** What was already asked since the page opened; null when nobody has that number. Never stored: it is personal data. */
const known = new Map<string, string | null>();

function toRequest({ docType, docNumber }: CartCustomer): PosCustomerNameRequest | null {
  const parsed = posCustomerNameRequestSchema.safeParse({ docType, docNumber: docNumber.trim() });
  return parsed.success ? parsed.data : null;
}

const keyOf = (customer: CartCustomer) => {
  const request = toRequest(customer);
  return request && `${request.docType} ${request.docNumber}`;
};

export function rememberName(customer: CartCustomer, name: string | null): void {
  const key = keyOf(customer);
  if (!key) return;
  if (known.size >= MAX_KNOWN) known.clear();
  known.set(key, name);
}

/** With another number, a name that came with the previous one is of someone else. One typed by hand stays. */
export function changeCustomer(previous: CartCustomer, next: CartCustomer): CartCustomer {
  const isSame = previous.docType === next.docType && previous.docNumber.trim() === next.docNumber.trim();
  if (isSame || next.name === "" || next.name !== previous.name) return next;
  const key = keyOf(previous);
  return key && known.get(key) === previous.name ? { ...next, name: "" } : next;
}

async function askName(request: PosCustomerNameRequest, signal: AbortSignal) {
  return parseResponse(posApi().api.v1.pos["customer-name"].$post({ json: request }, { init: { signal } }));
}

/**
 * Fills in the name behind a complete RUC or DNI, once, and only while the name is empty. Without connection or an
 * answer nothing happens: the seller types it, as always.
 */
export function useCustomerName(
  customer: CartCustomer,
  onChange: (customer: CartCustomer) => void,
  enabled: boolean,
): Lookup {
  const online = useOnline();
  const [lookup, setLookup] = useState<{ key: string; state: Lookup } | null>(null);
  /** The number already answered: a seller who empties the name wants to type another one. */
  const answered = useRef<string | null>(null);
  const key = enabled ? keyOf(customer) : null;
  const isEmpty = customer.name.trim() === "";

  const settle = useEffectEvent((name: string | null) => {
    answered.current = key;
    if (key) setLookup({ key, state: name === null ? "not_found" : "idle" });
    if (name !== null) onChange({ ...customer, name });
  });
  const start = useEffectEvent((signal: AbortSignal) => {
    const request = toRequest(customer);
    if (!key || !request) return;
    setLookup({ key, state: "searching" });
    askName(request, signal).then(
      (answer) => {
        if (signal.aborted) return;
        if (answer.status === "unavailable") return setLookup(null);
        const name = answer.status === "found" ? answer.name : null;
        rememberName(customer, name);
        settle(name);
      },
      () => {
        if (!signal.aborted) setLookup(null);
      },
    );
  });

  useEffect(() => {
    if (answered.current !== key) answered.current = null;
    if (!key || !isEmpty || answered.current === key) return;
    const name = known.get(key);
    if (name !== undefined) return settle(name);
    if (!online) return;
    const controller = new AbortController();
    const typing = setTimeout(() => start(controller.signal), TYPING_MS);
    const limit = setTimeout(() => {
      controller.abort();
      setLookup(null);
    }, TYPING_MS + REQUEST_TIMEOUT_MS);
    return () => {
      clearTimeout(typing);
      clearTimeout(limit);
      controller.abort();
    };
  }, [key, isEmpty, online]);

  return key && isEmpty && lookup?.key === key ? lookup.state : "idle";
}
