import { describe, expect, it } from "vitest";
import { amountToCents, centsToAmount, decimal, sum, toAmount, toQuantity, toUnitPrice } from "../src/decimal";
import { databaseUrl } from "../src/environments";

describe("decimal", () => {
  it("adds and multiplies without losing a céntimo", () => {
    expect(toAmount(sum(["0.10", "0.20"]))).toBe("0.30");
    expect(toAmount(decimal("3").times("33.3333333"))).toBe("100.00");
    expect(toAmount(sum(["999999999999.99", "0.01"]))).toBe("1000000000000.00");
  });

  it("rounds halves away from zero, like Postgres", () => {
    expect(toAmount("1.005")).toBe("1.01");
    expect(toAmount("-1.005")).toBe("-1.01");
    expect(toAmount("-0.001")).toBe("0.00");
    expect(toUnitPrice(decimal("10").div("1.18"))).toBe("8.4745763");
    expect(toQuantity("2.00005")).toBe("2.0001");
  });

  it("rejects JS numbers and text", () => {
    expect(() => decimal(0.1 as unknown as string)).toThrow();
    expect(() => decimal("")).toThrow();
    expect(() => decimal("1,5")).toThrow();
  });

  it("converts céntimos both ways", () => {
    expect(centsToAmount(1250)).toBe("12.50");
    expect(centsToAmount(-5)).toBe("-0.05");
    expect(amountToCents("12.50")).toBe(1250);
    expect(() => centsToAmount(12.5)).toThrow(RangeError);
    expect(() => amountToCents("12.505")).toThrow(RangeError);
  });
});

describe("databaseUrl", () => {
  const staging = "postgres://u:p@ep-staging.sa-east-1.aws.neon.tech/erp";

  it("reads each environment from its own variable", () => {
    expect(databaseUrl("local", {})).toContain("127.0.0.1");
    expect(databaseUrl("staging", { ERP_DATABASE_URL_STAGING: staging })).toBe(staging);
    expect(databaseUrl("preview", { ERP_DATABASE_URL_PREVIEW: staging })).toBe(staging);
    expect(() => databaseUrl("preview", { ERP_DATABASE_URL_STAGING: staging })).toThrow("ERP_DATABASE_URL_PREVIEW");
    expect(() => databaseUrl("production", { ERP_DATABASE_URL_STAGING: staging })).toThrow(
      "ERP_DATABASE_URL_PRODUCTION",
    );
  });

  it("rejects a connection string of the wrong place", () => {
    const pooled = staging.replace("ep-staging", "ep-staging-pooler");
    const both = { ERP_DATABASE_URL_STAGING: staging, ERP_DATABASE_URL_PRODUCTION: staging };
    expect(() => databaseUrl("local", { ERP_DATABASE_URL: staging })).toThrow("this machine");
    expect(() => databaseUrl("local", { ERP_DATABASE_URL: "postgres://u@localhost/x?host=ep-a.neon.tech" })).toThrow();
    expect(() => databaseUrl("staging", { ERP_DATABASE_URL_STAGING: "postgres://u@localhost/x" })).toThrow();
    expect(() => databaseUrl("staging", { ERP_DATABASE_URL_STAGING: pooled })).toThrow("direct");
    expect(() => databaseUrl("production", both)).toThrow("different Neon projects");
  });
});
