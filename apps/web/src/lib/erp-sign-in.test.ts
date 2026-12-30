import { expect, it } from "vitest";
import { erpSignInPath } from "./erp-sign-in";

const PATH = `/api/v1/erp/authorize?state=${"s".repeat(43)}`;
const search = (next: string) => `?${new URLSearchParams({ next })}`;

it("follows the sign-in of the ERP", () => {
  expect(erpSignInPath(search(PATH))).toBe(PATH);
});

it("ignores any other address", () => {
  for (const next of [
    "",
    "/admin",
    "/api/v1/erp/authorize",
    `${PATH}&next=/x`,
    `${PATH}\n`,
    `//evil.test${PATH}`,
    `https://evil.test${PATH}`,
    `/\\evil.test${PATH}`,
    "javascript:alert(1)",
  ]) {
    expect(erpSignInPath(search(next))).toBeNull();
  }
  expect(erpSignInPath("")).toBeNull();
});
