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
/** Then it is asked again: someone may have added or renamed the customer in the ERP. */
const FRESH_MS = 10 * 60_000;

type Lookup = "idle" | "searching" | "not_found";

/** The names this register already found. Never stored: they are personal data. */
const known = new Map<string, { name: string; at: number }>();

/** When another register, perhaps of another business, takes this page. */
export function forgetNames(): void {
  known.clear();
}

function toRequest({ docType, docNumber }: CartCustomer): PosCustomerNameRequest | null {
  const parsed = posCustomerNameRequestSchema.safeParse({ docType, docNumber: docNumber.trim() });
  return parsed.success ? parsed.data : null;
}

const keyOf = (customer: CartCustomer) => {
  const request = toRequest(customer);
  return request && `${request.docType} ${request.docNumber}`;
};

export function rememberName(customer: CartCustomer, name: string): void {
  const key = keyOf(customer);
  if (!key) return;
  known.delete(key);
  const [oldest] = known.keys();
  if (oldest && known.size >= MAX_KNOWN) known.delete(oldest);
  known.set(key, { name, at: Date.now() });
}

/** With another number, a name that came with the previous one is of someone else. One typed by hand stays. */
export function changeCustomer(previous: CartCustomer, next: CartCustomer): CartCustomer {
  const isSame = previous.docType === next.docType && previous.docNumber.trim() === next.docNumber.trim();
  if (isSame || next.name === "" || next.name !== previous.name) return next;
  const key = keyOf(previous);
  return key && known.get(key)?.name === previous.name ? { ...next, name: "" } : next;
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
        if (name !== null) rememberName(customer, name);
        settle(name);
      },
      () => {
        if (!signal.aborted) setLookup(null);
      },
    );
  });

  const isFound = useEffectEvent(() => key !== null && known.get(key)?.name === customer.name);

  useEffect(() => {
    if (answered.current !== key) answered.current = null;
    // Also when it was found before these fields opened.
    if (!isEmpty && isFound()) answered.current = key;
    if (!key || !isEmpty || answered.current === key) return;
    const before = known.get(key);
    if (before && Date.now() - before.at < FRESH_MS) return settle(before.name);
    if (!online) return;
    const controller = new AbortController();
    const typing = setTimeout(() => start(controller.signal), TYPING_MS);
    const stop = () => {
      clearTimeout(typing);
      clearTimeout(limit);
      controller.abort();
      // Only a search: that nobody has the number stays in sight.
      setLookup((current) => (current?.state === "searching" ? null : current));
    };
    const limit = setTimeout(stop, TYPING_MS + REQUEST_TIMEOUT_MS);
    return stop;
  }, [key, isEmpty, online]);

  return key && isEmpty && lookup?.key === key ? lookup.state : "idle";
}
