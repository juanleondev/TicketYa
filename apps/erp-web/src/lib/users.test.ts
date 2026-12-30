import type { Role } from "@ticketya/erp-api/session";
import { expect, test } from "vitest";
import { describePlaces, needsBranches, sameBranches } from "./users";

const branches = [
  { id: "a", name: "Centro", active: true },
  { id: "b", name: "Norte", active: false },
];

test.each<[Role[], "all" | string[], string, boolean]>([
  [["owner"], [], "Todas las sucursales", false],
  [["sales"], "all", "Todas las sucursales", false],
  [["sales", "warehouse"], ["a", "b"], "Centro, Norte (desactivada)", false],
  [["sales"], [], "Sin sucursal", true],
  [["accountant"], ["a"], "Consulta todas las sucursales", false],
  [["accountant", "sales"], ["a"], "Registra en Centro. Consulta todas.", false],
])("%j with %j: %s", (roles, given, text, missing) => {
  expect(describePlaces({ roles, branches: given }, branches)).toEqual({ text, missing });
});

test("only sales and warehouse need branches", () => {
  expect(needsBranches(["sales"])).toBe(true);
  expect(needsBranches(["accountant", "warehouse"])).toBe(true);
  expect(needsBranches(["accountant"])).toBe(false);
  expect(needsBranches(["owner", "sales"])).toBe(false);
  expect(needsBranches([])).toBe(false);
});

test("compares branches in any order", () => {
  expect(sameBranches(["a", "b"], ["b", "a"])).toBe(true);
  expect(sameBranches(["a"], ["b"])).toBe(false);
  expect(sameBranches("all", ["a"])).toBe(false);
  expect(sameBranches("all", "all")).toBe(true);
});
