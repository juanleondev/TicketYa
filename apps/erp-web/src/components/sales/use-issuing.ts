"use client";

import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import type { IssueSalesDocumentResponse } from "@ticketya/erp-api/schemas/sales-documents";
import type { Session } from "@ticketya/erp-api/session";
import { useEffect, useSyncExternalStore } from "react";
import { useWorkspace } from "@/components/shell/workspace";
import { InputError } from "@/lib/api";
import {
  type ClosedDocument,
  forgetSent,
  isRemembered,
  readClosed,
  readUnconfirmed,
  rememberSent,
  type SentDocument,
  saveClosed,
  sendDocument,
} from "@/lib/issuing";
import { type Draft, EMPTY_DRAFT, isEmpty } from "@/lib/sales-document";

/** A draft that was not typed, but taken from a closed document. */
export interface Filled {
  draft: Draft;
  origin: ClosedDocument & {
    branchId: string;
    /** What it had and could not be taken. */
    missing: string[];
    /** What was already paid for it, which waits to be given back. Null when nothing. */
    paid: string | null;
  };
}

interface Issuing {
  draft: Draft;
  /** Where the draft comes from. Null when it was typed. */
  origin: Filled["origin"] | null;
  /** Its branch, until the form opens in it. */
  openIn: string | null;
  /** Until their sale is issued again, or the user says that it was. */
  closed: ClosedDocument[];
  /** On its way. */
  sending: SentDocument | null;
  /** It got no answer: it may have been issued. */
  unconfirmed: SentDocument | null;
  /** Why the last one was not issued. */
  refusal: unknown;
  issued: { answer: IssueSalesDocumentResponse; branchName: string } | null;
  /** The user already saw it. */
  seen: boolean;
  /** Key of the last one that was sent from the draft. The others came from other tabs, and must not touch it. */
  draftKey: string | null;
}

/** One for each cache, and so for each session: nobody finds what someone else was writing. */
const stores = new WeakMap<QueryClient, Store>();

const warn = (event: BeforeUnloadEvent) => event.preventDefault();

/** Not in the cache itself: it tells React a moment later, and a field that is typed in quickly would lose letters. */
class Store {
  private listeners = new Set<() => void>();
  /** Keys that this browser did not let save: that they are not there says nothing. */
  readonly unsaved = new Set<string>();
  constructor(private state: Issuing) {}
  read = () => this.state;
  write = (changes: Partial<Issuing>) => {
    this.state = { ...this.state, ...changes };
    // Closing the tab or reloading would lose it, from any section.
    const unsaved = !isEmpty(this.state.draft) || this.state.sending !== null;
    if (unsaved) window.addEventListener("beforeunload", warn);
    else window.removeEventListener("beforeunload", warn);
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
    origin: null,
    openIn: null,
    closed: readClosed(session) ?? [],
    sending: null,
    unconfirmed: readUnconfirmed(session),
    refusal: null,
    issued: null,
    seen: false,
    draftKey: null,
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
  const store = storeOf(client, session);
  const { read, write, subscribe, unsaved } = store;
  const state = useSyncExternalStore(subscribe, read, read);

  /** What it was written from is done with; a draft that is another sale stays. */
  const withoutDraftOf = ({ key }: SentDocument) =>
    key === read().draftKey ? { draft: EMPTY_DRAFT, origin: null } : {};

  /** From what is saved, that another tab may have changed. */
  function changeClosed(change: (closed: ClosedDocument[]) => ClosedDocument[]) {
    const closed = change(readClosed(session) ?? read().closed);
    saveClosed(session, closed);
    write({ closed });
  }
  /** Its sale has its document: also a draft that came from it is done with. */
  function dropClosed(id: string) {
    changeClosed((closed) => closed.filter((document) => document.id !== id));
    if (read().origin?.id === id) write({ draft: EMPTY_DRAFT, origin: null });
  }

  /**
   * Another tab may have settled the one that this tab does not know about, and then issued the sale again: sending it
   * now would be the second one. True when it did.
   */
  function settledElsewhere(): boolean {
    const { unconfirmed, sending } = read();
    if (!unconfirmed || sending || unsaved.has(unconfirmed.key) || isRemembered(session, unconfirmed.key)) return false;
    write({
      unconfirmed: readUnconfirmed(session),
      refusal: new InputError("El comprobante sin confirmar ya se resolvió en otra pestaña."),
      ...withoutDraftOf(unconfirmed),
    });
    return true;
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: it reads the store, which is one for each session.
  useEffect(() => {
    settledElsewhere();
    const onStorage = () => {
      settledElsewhere();
      const closed = readClosed(session);
      if (closed && JSON.stringify(closed) !== JSON.stringify(read().closed)) write({ closed });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [store]);

  async function send(sent: SentDocument, again: boolean) {
    // Not the state of the screen: the second click of two arrives before it is drawn.
    if (read().sending) return;
    if (!again && !rememberSent(session, sent)) unsaved.add(sent.key);
    write({ sending: sent, refusal: null });
    const outcome = await sendDocument(api, sent, again);
    if (outcome.status === "unknown") {
      write({ sending: null, unconfirmed: sent, refusal: outcome.error });
      // It may be there.
      client.invalidateQueries({ queryKey: ["list"] });
      return;
    }
    forgetSent(session, sent.key);
    if (outcome.status === "refused") {
      write({ sending: null, unconfirmed: readUnconfirmed(session), refusal: outcome.error });
      return;
    }
    write({
      sending: null,
      unconfirmed: null,
      issued: { answer: outcome.answer, branchName: sent.summary.branchName },
      seen: false,
      ...withoutDraftOf(sent),
    });
    if (sent.replaces) dropClosed(sent.replaces);
    client.invalidateQueries({ queryKey: ["stock"] });
    client.invalidateQueries({ queryKey: ["list"] });
  }

  return {
    ...state,
    setDraft: (change: (draft: Draft) => Draft) => {
      const draft = change(read().draft);
      // With nothing left of the closed one, what comes next is another sale, with its own payment.
      const emptied = read().origin !== null && !draft.customer && draft.lines.length === 0;
      write({ refusal: null, ...(emptied ? { draft: EMPTY_DRAFT, origin: null } : { draft }) });
    },
    /** As it is now, for what ends after the screen was drawn. */
    current: read,
    /** Writes it in the place of the draft, which must not be lost without asking. Nothing is sent. */
    fill: ({ draft, origin }: Filled) => {
      const { issued, seen } = read();
      // An answer that nobody saw stays first.
      write({
        draft,
        origin,
        openIn: origin.branchId,
        draftKey: null,
        refusal: null,
        ...(issued && seen && { issued: null, seen: false }),
      });
    },
    opened: () => write({ openIn: null }),
    addClosed: (document: ClosedDocument) =>
      changeClosed((closed) => [...closed.filter(({ id }) => id !== document.id), document]),
    dropClosed,
    /** Issues a new document. Its key is its own: only `retry` repeats one. */
    issue: (sent: Omit<SentDocument, "key" | "replaces">) => {
      // While one may exist, also from another tab, nothing new goes out: it could be the same sale.
      const unconfirmed = read().unconfirmed ?? readUnconfirmed(session);
      if (read().sending) return;
      if (unconfirmed) return write({ unconfirmed, refusal: null });
      const key = crypto.randomUUID();
      write({ draftKey: key });
      void send({ ...sent, key, replaces: read().origin?.id }, false);
    },
    retry: () => {
      if (settledElsewhere()) return;
      const { unconfirmed } = read();
      if (unconfirmed) void send(unconfirmed, true);
    },
    /** Stops asking about it. The draft goes too: sending it again could be the second document of the same sale. */
    giveUp: () => {
      const { unconfirmed } = read();
      if (!unconfirmed) return;
      forgetSent(session, unconfirmed.key);
      client.invalidateQueries({ queryKey: ["list"] });
      write({ unconfirmed: readUnconfirmed(session), refusal: null, ...withoutDraftOf(unconfirmed) });
    },
    startAnother: () => write({ issued: null, seen: false, refusal: null, unconfirmed: readUnconfirmed(session) }),
    markSeen: () => write({ seen: true }),
  };
}
