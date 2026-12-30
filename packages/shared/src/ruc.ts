/** Kinds of taxpayer SUNAT gives a RUC to: people (10, 15, 16, 17) and companies (20). */
const RUC_PATTERN = /^(10|15|16|17|20)\d{9}$/;
const WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];

/** Whether a RUC has 11 digits, a prefix that exists and the right check digit (modulo 11). */
export function isValidRuc(ruc: string): boolean {
  if (!RUC_PATTERN.test(ruc)) return false;
  const sum = WEIGHTS.reduce((total, weight, index) => total + weight * Number(ruc[index]), 0);
  return (11 - (sum % 11)) % 10 === Number(ruc[10]);
}
