"use client";

import { useQuery } from "@tanstack/react-query";
import type { Session } from "@ticketya/erp-api/session";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { ErrorState } from "@/components/common";
import { Skeleton } from "@/components/ui/skeleton";
import { api, apiErrorStatus, parseResponse } from "@/lib/api";
import { type Branch, currentBranch, fetchBranches, readSavedBranch, saveBranch } from "@/lib/branches";

export interface Workspace {
  session: Session;
  /** The session ended with the ERP open. The screen stays, so that nothing typed is lost. */
  signedOut: boolean;
  /** Null until the owner enters its data. */
  company: { id: string; ruc: string; legalName: string } | null;
  branches: Branch[];
  /** The branch the user works in; null when there are none, or when theirs was closed. */
  branch: Branch | null;
  /** The branch they were in, once it is no longer available: they must choose another. */
  closedBranch: Branch | null;
  selectBranch: (branch: Branch) => void;
}

const WorkspaceContext = createContext<Workspace | null>(null);

/** Who is working, in which company and in which branch. Any screen under the ERP menu can use it. */
export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error("useWorkspace needs a WorkspaceProvider");
  return workspace;
}

export const companyQueryKey = (tenantId: string) => ["company", tenantId];

async function fetchCompany() {
  try {
    return (await parseResponse(api.company.$get())).company;
  } catch (error) {
    if (apiErrorStatus(error) === 404) return null;
    throw error;
  }
}

/** Loads everything before drawing a screen, so none works for the wrong company or branch. */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { data: session, error, refetch } = useQuery({ queryKey: ["me"], queryFn: () => parseResponse(api.me.$get()) });
  // Once loaded, a refresh that fails keeps what is on the screen.
  if (!session) return error ? <LoadError error={error} onRetry={refetch} /> : <Loading />;
  // `key`: with a session of another business, start again instead of mixing both.
  return (
    <TenantWorkspace key={session.tenantId} session={session} signedOut={apiErrorStatus(error) === 401}>
      {children}
    </TenantWorkspace>
  );
}

function TenantWorkspace({
  session,
  signedOut,
  children,
}: Pick<Workspace, "session" | "signedOut"> & { children: ReactNode }) {
  const { tenantId } = session;
  const company = useQuery({ queryKey: companyQueryKey(tenantId), queryFn: fetchCompany });
  const branches = useQuery({ queryKey: ["branches", tenantId], queryFn: fetchBranches });
  // Only the user changes it. A new list, a reload or another tab must not move them to another
  // branch, where their next documents would be issued.
  const [chosen, setChosen] = useState(() => readSavedBranch(tenantId));
  const { branch, closedBranch } = currentBranch(branches.data ?? [], chosen);

  // Remembers the branch they start in too, not only the one they select.
  useEffect(() => {
    if (!branch) return;
    setChosen(branch);
    saveBranch(tenantId, branch);
  }, [tenantId, branch]);

  const failed = [company, branches].filter((query) => query.isError && query.data === undefined);
  if (failed[0]) {
    return <LoadError error={failed[0].error} onRetry={() => failed.map((query) => query.refetch())} />;
  }
  if (company.data === undefined || !branches.data) return <Loading />;

  const workspace: Workspace = {
    session,
    signedOut,
    company: company.data,
    branches: branches.data,
    branch,
    closedBranch,
    selectBranch: setChosen,
  };
  return <WorkspaceContext value={workspace}>{children}</WorkspaceContext>;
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
