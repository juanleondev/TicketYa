"use client";

import { useQuery } from "@tanstack/react-query";
import type { CompanyResponse } from "@ticketya/erp-api/schemas/company";
import { actingAs, branchScope, type Session } from "@ticketya/erp-api/session";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { ErrorState } from "@/components/common";
import { EntryLink, EntryScreen, OtherAccountButton } from "@/components/entry-screen";
import { Providers } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { type Api, apiErrorMessage, apiErrorStatus, createApi, parseResponse } from "@/lib/api";
import {
  ALL_BRANCHES,
  type Branch,
  canSeeAll,
  currentBranch,
  readableBranches,
  readOnlyReason,
  readSavedBranch,
  saveBranch,
} from "@/lib/branches";
import { forgetSignIn, justSignedIn, SIGN_IN_URL, TICKETYA_URL } from "@/lib/sign-in";

export interface Workspace {
  /** Client of the API for this session. It refuses to work for another one. */
  api: Api;
  session: Session;
  /** The session ended with the ERP open. The screen stays, so that nothing typed is lost. */
  signedOut: boolean;
  /** Null until the owner enters its data. */
  company: CompanyResponse["company"] | null;
  /** The active ones the user may see. */
  branches: Branch[];
  /** The branch the user works in; null when there are none, when theirs was closed or in `allBranches`. */
  branch: Branch | null;
  /** The branch they were in, once it is no longer available: they must choose another. */
  closedBranch: Branch | null;
  /** The user may see every branch at once, only to read. */
  seesAll: boolean;
  /** They are doing it. */
  allBranches: boolean;
  /** Filter for whatever is kept per branch; null when there is none to show. Put it in the query key too. */
  branchFilter: { branchId?: string } | null;
  /** Why nothing kept per branch can be created or changed now; null when it can. */
  readOnly: string | null;
  selectBranch: (branch: Branch) => void;
}

const WorkspaceContext = createContext<Workspace | null>(null);

/** Who is working, in which company and in which branch. Any screen under the ERP menu can use it. */
export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error("useWorkspace needs a WorkspaceProvider");
  return workspace;
}

export const companyQueryKey = ["company"];

async function fetchCompany(api: Api) {
  try {
    return (await parseResponse(api.company.$get())).company;
  } catch (error) {
    if (apiErrorStatus(error) === 404) return null;
    throw error;
  }
}

/** Loads everything before drawing a screen, so none works for the wrong company or branch. */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const {
    data: session,
    error,
    refetch,
  } = useQuery({
    queryKey: ["me"],
    queryFn: () => parseResponse(createApi().me.$get()),
    // Another tab may have signed in as someone else a second ago.
    refetchOnWindowFocus: "always",
  });
  // Once loaded, a refresh that fails keeps what is on the screen.
  if (!session) return error ? <Refused error={error} onRetry={refetch} /> : <Loading />;
  // `key`: with another user or business, start again with an empty cache instead of mixing both.
  return (
    <Providers key={actingAs(session)}>
      <SessionWorkspace session={session} signedOut={apiErrorStatus(error) === 401}>
        {children}
      </SessionWorkspace>
    </Providers>
  );
}

function SessionWorkspace({
  session: latest,
  signedOut,
  children,
}: Pick<Workspace, "session" | "signedOut"> & { children: ReactNode }) {
  // The user and the tenant never change here, see `key`. The latest has their current roles.
  const [session] = useState(latest);
  useEffect(forgetSignIn, []);
  const [api] = useState(() => createApi(session));
  const company = useQuery({ queryKey: companyQueryKey, queryFn: () => fetchCompany(api) });
  const branches = useQuery({
    queryKey: ["branches"],
    queryFn: async (): Promise<Branch[]> => (await parseResponse(api.branches.$get({ query: {} }))).branches,
  });
  // Only the user changes it. A new list, a reload or another tab must not move them to another
  // branch, where their next documents would be issued.
  const [chosen, setChosen] = useState(() => readSavedBranch(session));
  // With the latest session: a branch taken away disappears as soon as it is refreshed.
  const scope = branchScope(latest);
  const mine = readableBranches(branches.data ?? [], scope);
  const seesAll = canSeeAll(mine, latest);
  const workplace = currentBranch(mine, chosen, seesAll, scope.write);
  const { branch, allBranches, closedBranch } = workplace;
  const current = allBranches ? ALL_BRANCHES : branch;
  const [currentId, currentName] = [current?.id, current?.name];

  // Remembers the branch they start in too, not only the one they select. Again on focus, so that a
  // link opened in a new tab starts in the branch of the tab in use.
  useEffect(() => {
    if (currentId === undefined || currentName === undefined) return;
    const place = { id: currentId, name: currentName };
    setChosen(place);
    const save = () => saveBranch(session, place);
    save();
    window.addEventListener("focus", save);
    return () => window.removeEventListener("focus", save);
  }, [session, currentId, currentName]);

  const failed = [company, branches].filter((query) => query.isError && query.data === undefined);
  if (failed[0]) {
    return <LoadError error={failed[0].error} onRetry={() => failed.map((query) => query.refetch())} />;
  }
  if (company.data === undefined || !branches.data) return <Loading />;

  const workspace: Workspace = {
    api,
    session: latest,
    signedOut,
    company: company.data,
    branches: mine,
    branch,
    closedBranch,
    seesAll,
    allBranches,
    branchFilter: allBranches ? {} : branch ? { branchId: branch.id } : null,
    readOnly: readOnlyReason(workplace, latest),
    selectBranch: setChosen,
  };
  return <WorkspaceContext value={workspace}>{children}</WorkspaceContext>;
}

/** Nobody is in: not signed in, or signed in without access to the ERP. */
function Refused({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const status = apiErrorStatus(error);
  if (status === 401) return <GoToSignIn />;
  if (status !== 403) return <LoadError error={error} onRetry={onRetry} />;
  return (
    <EntryScreen title="Todavía no tienes acceso" message={apiErrorMessage(error)}>
      <Button size="lg" className="h-11 w-full" onClick={onRetry}>
        Reintentar
      </Button>
      <EntryLink href={TICKETYA_URL} variant="outline">
        Ir a TicketYa
      </EntryLink>
      <OtherAccountButton />
    </EntryScreen>
  );
}

function GoToSignIn() {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    // Going again would never end.
    if (justSignedIn()) setFailed(true);
    else window.location.replace(SIGN_IN_URL);
  }, []);
  if (!failed) return <Loading />;
  return (
    <EntryScreen title="No pudimos abrir tu sesión" message="Revisa que tu navegador acepte cookies y vuelve a entrar.">
      <EntryLink href={SIGN_IN_URL}>Volver a entrar</EntryLink>
    </EntryScreen>
  );
}

function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <main className="mx-auto max-w-xl p-6">
      <ErrorState error={error} onRetry={onRetry} />
    </main>
  );
}

function Loading() {
  return (
    <div className="mx-auto grid max-w-5xl gap-3 p-6" role="status" aria-label="Cargando">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
