/** Roles in the ERP. The owner may do everything; the accountant only reads and exports. */
export const ROLES = ["owner", "sales", "warehouse", "accountant"] as const;
export type Role = (typeof ROLES)[number];
