"use client";

import { useQuery } from "@tanstack/react-query";
import type { Session } from "@ticketya/erp-api/session";
import { createContext, type ReactNode, useContext, useState } from "react";
import { ErrorState } from "@/components/common";
import { Skeleton } from "@/components/ui/skeleton";
import { api, apiErrorStatus, parseResponse } from "@/lib/api";
import { type Branch, fetchBranches, pickBranch } from "@/lib/branches";

export interface Workspace {
  session: Session;
  /** Null until the owner enters its data. */
  company: { id: string; ruc: string; legalName: string } | null;
  branches: Branch[];
  /** The branch the user works in; null when there are none yet. */
  branch: Branch | null;
  selectBranch: (id: string) => void;
}

const WorkspaceContext = createContext<Workspace | null>(null);

/** Who is working, in which company and in which branch. Any screen under the ERP menu can use it. */
export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error("useWorkspace needs a WorkspaceProvider");
  return workspace;
}

export const companyQueryKey = ["company"];

async function fetchCompany() {
  try {
    return (await parseResponse(api.company.$get())).company;
  } catch (error) {
    if (apiErrorStatus(error) === 404) return null;
    throw error;
  }
}

const branchKey = (tenantId: string) => `erp.branch.${tenantId}`;

/** Loads everything before drawing a screen, so none works for the wrong company or branch. */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const session = useQuery({ queryKey: ["me"], queryFn: () => parseResponse(api.me.$get()) });
  const company = useQuery({ queryKey: companyQueryKey, queryFn: fetchCompany });
  const branches = useQuery({ queryKey: ["branches"], queryFn: fetchBranches });
  const [chosenId, setChosenId] = useState<string | null>(null);

  // Only the first load can fail here: a later refresh that fails keeps what is on the screen.
  const failed = [session, company, branches].filter((query) => query.isError && query.data === undefined);
  const [first] = failed;
  if (first) {
    return (
      <main className="mx-auto max-w-xl p-6">
        <ErrorState error={first.error} onRetry={() => failed.map((query) => query.refetch())} />
      </main>
    );
  }
  if (!session.data || company.data === undefined || !branches.data) {
    return (
      <div className="mx-auto grid max-w-5xl gap-3 p-6" role="status" aria-label="Cargando">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const key = branchKey(session.data.tenantId);
  const workspace: Workspace = {
    session: session.data,
    company: company.data,
    branches: branches.data,
    branch: pickBranch(branches.data, chosenId ?? localStorage.getItem(key)),
    selectBranch: (id) => {
      setChosenId(id);
      localStorage.setItem(key, id);
    },
  };
  return <WorkspaceContext value={workspace}>{children}</WorkspaceContext>;
}
