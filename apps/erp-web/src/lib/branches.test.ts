import type { Role } from "@ticketya/erp-api/session";
import { expect, test } from "vitest";
import { ALL_BRANCHES, canSeeAll, currentBranch, readableBranches, readOnlyReason } from "./branches";

const centro = { id: "a", name: "Centro" };
const norte = { id: "b", name: "Norte" };

test("never moves the user to another branch", () => {
  expect(currentBranch([centro, norte], norte)).toEqual({ branch: norte, allBranches: false, closedBranch: null });
  expect(currentBranch([centro], norte)).toEqual({ branch: null, allBranches: false, closedBranch: norte });
  expect(currentBranch([], norte)).toEqual({ branch: null, allBranches: false, closedBranch: norte });
});

test("starts in the first one, if there is any", () => {
  expect(currentBranch([centro, norte], null)).toEqual({ branch: centro, allBranches: false, closedBranch: null });
  expect(currentBranch([], null)).toEqual({ branch: null, allBranches: false, closedBranch: null });
});

const session = (roles: Role[], branches: "all" | string[] = []) => ({
  tenantId: "t",
  user: { id: "u", name: "Ana" },
  roles,
  branches,
});

test("starts where the user can register, if they read more branches than those", () => {
  expect(currentBranch([centro, norte], null, true, ["b"]).branch).toEqual(norte);
  expect(currentBranch([centro, norte], null, true, []).branch).toEqual(centro);
});

test("shows only the branches the user may see", () => {
  expect(readableBranches([centro, norte], { read: ["b"], write: ["b"] })).toEqual([norte]);
  expect(readableBranches([centro, norte], { read: "all", write: [] })).toEqual([centro, norte]);
  expect(readableBranches([centro, norte], { read: [], write: [] })).toEqual([]);
});

test("only owners and accountants see several branches together", () => {
  expect(canSeeAll([centro, norte], session(["owner"]))).toBe(true);
  expect(canSeeAll([centro, norte], session(["sales", "accountant"], ["a"]))).toBe(true);
  expect(canSeeAll([centro, norte], session(["sales"], "all"))).toBe(false);
  expect(canSeeAll([centro], session(["owner"]))).toBe(false);
});

test("whoever stops seeing all of them chooses one, unless there is only one", () => {
  const all = { branch: null, allBranches: true, closedBranch: null };
  expect(currentBranch([centro, norte], ALL_BRANCHES, true)).toEqual(all);
  const none = { branch: null, allBranches: false, closedBranch: ALL_BRANCHES };
  expect(currentBranch([centro, norte], ALL_BRANCHES, false)).toEqual(none);
  expect(currentBranch([], ALL_BRANCHES, false)).toEqual(none);
  expect(currentBranch([norte], ALL_BRANCHES, false)).toEqual({
    branch: norte,
    allBranches: false,
    closedBranch: null,
  });
});

test("says why nothing can be created", () => {
  const at = (branch: typeof centro | null, allBranches = false) => ({ branch, allBranches, closedBranch: null });
  expect(readOnlyReason(at(centro), session(["owner"]))).toBeNull();
  expect(readOnlyReason(at(null, true), session(["owner"]))).toMatch("todas las sucursales");
  expect(readOnlyReason(at(null), session(["sales"], ["a"]))).toBe("Elige una sucursal para registrar algo.");
  expect(readOnlyReason(at(null), session(["sales"]))).toMatch("No tienes una sucursal asignada");
  expect(readOnlyReason(at(centro), session(["accountant"]))).toBe("Tu acceso es solo de consulta.");
  expect(readOnlyReason(at(norte), session(["sales", "accountant"], ["a"]))).toBe("En Norte solo puedes consultar.");
  expect(readOnlyReason(at(centro), session(["sales", "accountant"], ["a"]))).toBeNull();
});
