import { expect, test } from "vitest";
import { formatAddress, formatCredit, formatTaxStatus, hasTaxProblem } from "./parties";

// Intl separates the symbol with a no-break space.
const plain = (text: string | null) => text?.replace(/\u00a0/g, " ");

test("says the credit in words", () => {
  expect(formatCredit({ paymentTermDays: 0, creditLimit: "0.00" })).toBe("Solo al contado");
  expect(plain(formatCredit({ paymentTermDays: 30, creditLimit: "5000.00" }))).toBe("30 días, hasta S/ 5,000.00");
  expect(formatCredit({ paymentTermDays: 1, creditLimit: "0.00" })).toBe("1 día");
  // More digits than a float keeps.
  expect(plain(formatCredit({ paymentTermDays: 0, creditLimit: "999999999999.99" }))).toBe(
    "hasta S/ 999,999,999,999.99",
  );
});

test("adds the district to the address", () => {
  expect(formatAddress({ address: "Av. Uno 1", ubigeo: "150122" })).toBe("Av. Uno 1 · Miraflores, Lima, Lima");
  expect(formatAddress({ address: "Av. Uno 1", ubigeo: null })).toBe("Av. Uno 1");
  expect(formatAddress({ address: null, ubigeo: "999999" })).toBe("ubigeo 999999");
  expect(formatAddress({ address: null, ubigeo: null })).toBeNull();
});

test("warns about what SUNAT reports, and not when it was never asked", () => {
  expect(hasTaxProblem({ taxStatus: null, taxCondition: null })).toBe(false);
  expect(hasTaxProblem({ taxStatus: "ACTIVO", taxCondition: "HABIDO" })).toBe(false);
  expect(hasTaxProblem({ taxStatus: "BAJA DE OFICIO", taxCondition: "HABIDO" })).toBe(true);
  expect(hasTaxProblem({ taxStatus: "ACTIVO", taxCondition: "NO HABIDO" })).toBe(true);
  expect(formatTaxStatus({ taxStatus: "ACTIVO", taxCondition: null })).toBe("ACTIVO");
  expect(formatTaxStatus({ taxStatus: null, taxCondition: null })).toBeNull();
});
