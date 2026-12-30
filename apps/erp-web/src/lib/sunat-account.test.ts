import { expect, test } from "vitest";
import { describeProblem, expiresSoon, lastDay, needsBoth, type SunatAccount } from "./sunat-account";

const account = (problem: SunatAccount["problem"]): SunatAccount => ({
  solUser: "USUARIO1",
  guides: null,
  certificate: { validFrom: "2026-01-01T00:00:00.000Z", validTo: "2027-01-31T04:59:59.000Z", namesRuc: true },
  problem,
});
const { certificate } = account(null);

test("the last day is the one of Lima", () => {
  expect(lastDay(certificate)).toBe("30/01/2027");
});

test("warns from a month before", () => {
  const at = (now: string) => expiresSoon(certificate, new Date(now));
  expect(at("2026-12-30T12:00:00-05:00")).toBeNull();
  expect(at("2026-12-31T00:00:00-05:00")).toBe("Vence en 30 días");
  expect(at("2027-01-29T23:00:00-05:00")).toBe("Vence mañana");
  expect(at("2027-01-30T08:00:00-05:00")).toBe("Vence hoy");
  expect(at("2027-01-31T08:00:00-05:00")).toBeNull();
});

test("says what to do with each problem", () => {
  expect(describeProblem(account(null))).toBeNull();
  expect(describeProblem(account("expired"))).toContain("venció el 30/01/2027");
  expect(needsBoth(account("expired"))).toBe(false);
  for (const problem of ["ruc_changed", "unreadable"] as const) {
    expect(describeProblem(account(problem))).toContain("certificado y");
    expect(needsBoth(account(problem))).toBe(true);
  }
});
