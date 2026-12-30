import { expect, test } from "vitest";
import { pickBranch } from "./branches";

const branches = [
  { id: "a", name: "Centro" },
  { id: "b", name: "Norte" },
];

test("keeps the branch chosen before while it exists", () => {
  expect(pickBranch(branches, "b")?.name).toBe("Norte");
  expect(pickBranch(branches, "closed")?.name).toBe("Centro");
  expect(pickBranch(branches, null)?.name).toBe("Centro");
  expect(pickBranch([], "a")).toBeNull();
});
