"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { IssueSalesDocumentResponse } from "@ticketya/erp-api/schemas/sales-documents";
import { useCallback } from "react";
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

const KEY = ["issuing"];

/**
 * The document being written and what happened to the last one that was sent. It lives in the cache and not in the
 * screen: going to another section and coming back loses nothing, nor hides an answer that arrived meanwhile.
 */
export function useIssuing() {
  const { api, session } = useWorkspace();
  const client = useQueryClient();
  const { data } = useQuery<Issuing>({
    queryKey: KEY,
    queryFn: () => read(),
    enabled: false,
    initialData: () => ({
      draft: EMPTY_DRAFT,
      sending: null,
      unconfirmed: readUnconfirmed(session),
      refusal: null,
      issued: null,
    }),
    gcTime: Number.POSITIVE_INFINITY,
    // What the client keeps is not JSON of ours: errors too.
    structuralSharing: false,
  });
  const read = useCallback(() => client.getQueryData<Issuing>(KEY) as Issuing, [client]);
  const write = useCallback(
    (changes: Partial<Issuing>) => client.setQueryData<Issuing>(KEY, { ...read(), ...changes }),
    [client, read],
  );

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
    ...data,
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
