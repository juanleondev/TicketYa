import { ROLES } from "@ticketya/erp-db/roles";
import { z } from "zod";

export const userParamSchema = z.object({ userId: z.string().min(1).max(128) });

/** An empty list takes the access away. */
export const setUserRolesRequestSchema = z.object({
  roles: z.array(z.enum(ROLES)).transform((roles) => ROLES.filter((role) => roles.includes(role))),
});

const userSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  roles: z.array(z.enum(ROLES)),
  /** Owner of the business in TicketYa: always an owner here, and their roles cannot be changed. */
  isTenantOwner: z.boolean(),
});
export type User = z.infer<typeof userSchema>;

export const usersResponseSchema = z.object({ users: z.array(userSchema) });
export type UsersResponse = z.infer<typeof usersResponseSchema>;

export const userResponseSchema = z.object({ user: userSchema });
export type UserResponse = z.infer<typeof userResponseSchema>;
