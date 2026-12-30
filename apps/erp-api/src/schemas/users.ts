import { ROLES } from "@ticketya/erp-db/roles";
import { z } from "zod";
import { branchesSchema } from "../lib/session";

export const userParamSchema = z.object({ userId: z.string().min(1).max(128) });

/** Without roles, the access is taken away. Without `branches`, they keep the ones they have. */
export const setUserRolesRequestSchema = z.object({
  roles: z.array(z.enum(ROLES)).transform((roles) => ROLES.filter((role) => roles.includes(role))),
  branches: branchesSchema.optional(),
});
export type SetUserRolesRequest = z.infer<typeof setUserRolesRequestSchema>;

const userSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  roles: z.array(z.enum(ROLES)),
  /** Where they work. An owner works in all of them, and an accountant reads all, whatever this says. */
  branches: branchesSchema,
  /** Owner of the business in TicketYa: always an owner here, and their roles cannot be changed. */
  isTenantOwner: z.boolean(),
});
export type User = z.infer<typeof userSchema>;

export const usersResponseSchema = z.object({ users: z.array(userSchema) });
export type UsersResponse = z.infer<typeof usersResponseSchema>;

export const userNamesResponseSchema = z.object({ users: z.array(userSchema.pick({ id: true, name: true })) });
export type UserNamesResponse = z.infer<typeof userNamesResponseSchema>;

export const userResponseSchema = z.object({ user: userSchema });
export type UserResponse = z.infer<typeof userResponseSchema>;
