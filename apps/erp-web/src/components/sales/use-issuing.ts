"use client";

import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import type { IssueSalesDocumentResponse } from "@ticketya/erp-api/schemas/sales-documents";
import type { Session } from "@ticketya/erp-api/session";
import { useSyncExternalStore } from "react";
import { useWorkspace } from "@/components/shell/workspace";
import { forgetSent, readUnconfirmed, rememberSent, type SentDocument, sendDocument } from "@/lib/issuing";
import { type Draft, EMPTY_DRAFT } from "@/lib/sales-document";

interface Issuing {
  draft: Draft;
  /** On its way. */
  sending: SentDocument | null;
  /** It got no answer: it may have been issued. */
  unconfirmed: SentDocument | null;
  /** Why the last one was not issued. */
  refusal: unknown;
  issued: { answer: IssueSalesDocumentResponse; branchName: string } | null;
}

/** One for each cache, and so for each session: nobody finds what someone else was writing. */
const stores = new WeakMap<QueryClient, Store>();

/** Not in the cache itself: it tells React a moment later, and a field that is typed in quickly would lose letters. */
class Store {
  private listeners = new Set<() => void>();
  constructor(private state: Issuing) {}
  read = () => this.state;
  write = (changes: Partial<Issuing>) => {
    this.state = { ...this.state, ...changes };
    for (const listener of this.listeners) listener();
  };
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

function storeOf(client: QueryClient, session: Session): Store {
  const existing = stores.get(client);
  if (existing) return existing;
  const store = new Store({
    draft: EMPTY_DRAFT,
    sending: null,
    unconfirmed: readUnconfirmed(session),
    refusal: null,
    issued: null,
  });
  stores.set(client, store);
  return store;
}

/**
 * The document being written and what happened to the last one that was sent. It does not live in the screen: going to
 * another section and coming back loses nothing, nor hides an answer that arrived meanwhile.
 */
export function useIssuing() {
  const { api, session } = useWorkspace();
  const client = useQueryClient();
  const { read, write, subscribe } = storeOf(client, session);
  const state = useSyncExternalStore(subscribe, read, read);

  async function send(sent: SentDocument, again: boolean) {
    // Not the state of the screen: the second click of two arrives before it is drawn.
    if (read().sending) return;
    if (!again) rememberSent(session, sent);
    write({ sending: sent, refusal: null });
    const outcome = await sendDocument(api, sent, again);
    if (outcome.status === "unknown") {
      write({ sending: null, unconfirmed: sent, refusal: outcome.error });
      return;
    }
    forgetSent(session, sent.key);
    if (outcome.status === "refused") {
      write({ sending: null, unconfirmed: null, refusal: outcome.error });
      return;
    }
    write({
      sending: null,
      unconfirmed: null,
      draft: EMPTY_DRAFT,
      issued: { answer: outcome.answer, branchName: sent.summary.branchName },
    });
    client.invalidateQueries({ queryKey: ["stock"] });
    client.invalidateQueries({ queryKey: ["list"] });
  }

  return {
    ...state,
    setDraft: (change: (draft: Draft) => Draft) => write({ draft: change(read().draft), refusal: null }),
    /** Issues a new document. Its key is its own: only `retry` repeats one. */
    issue: (sent: Omit<SentDocument, "key">) => {
      // While another one may exist, nothing new goes out: it could be the same sale.
      if (!read().unconfirmed) void send({ ...sent, key: crypto.randomUUID() }, false);
    },
    retry: () => {
      const { unconfirmed } = read();
      if (unconfirmed) void send(unconfirmed, true);
    },
    /** Stops asking about it. The draft goes too: sending it again could be the second document of the same sale. */
    giveUp: () => {
      const { unconfirmed } = read();
      if (!unconfirmed) return;
      forgetSent(session, unconfirmed.key);
      write({ unconfirmed: null, refusal: null, draft: EMPTY_DRAFT });
    },
    startAnother: () => write({ issued: null, refusal: null, unconfirmed: readUnconfirmed(session) }),
  };
}
