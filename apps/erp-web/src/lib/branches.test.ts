import { expect, test } from "vitest";
import { currentBranch } from "./branches";

const centro = { id: "a", name: "Centro" };
const norte = { id: "b", name: "Norte" };

test("never moves the user to another branch", () => {
  expect(currentBranch([centro, norte], norte)).toEqual({ branch: norte, closedBranch: null });
  expect(currentBranch([centro], norte)).toEqual({ branch: null, closedBranch: norte });
  expect(currentBranch([], norte)).toEqual({ branch: null, closedBranch: norte });
});

test("starts in the first one, if there is any", () => {
  expect(currentBranch([centro, norte], null)).toEqual({ branch: centro, closedBranch: null });
  expect(currentBranch([], null)).toEqual({ branch: null, closedBranch: null });
});
