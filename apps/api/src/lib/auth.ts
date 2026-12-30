import { createDb, type Database, schema } from "@ticketya/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { organization } from "better-auth/plugins";
import { asc, eq } from "drizzle-orm";
import type { Context } from "hono";
import type { AppEnv, Bindings } from "../types";

const ADMIN_ROLES = ["owner", "admin"];

/**
 * Organization a new session starts in: the first one where the user is an
 * owner or admin, else their first membership. Without it every sign-in
 * would start with no active organization and the panel could not load.
 */
async function defaultOrganizationId(db: Database, userId: string): Promise<string | null> {
  const memberships = await db
    .select({ organizationId: schema.member.organizationId, role: schema.member.role })
    .from(schema.member)
    .where(eq(schema.member.userId, userId))
    .orderBy(asc(schema.member.createdAt));
  const admin = memberships.find((m) => m.role.split(",").some((role) => ADMIN_ROLES.includes(role.trim())));
  return (admin ?? memberships[0])?.organizationId ?? null;
}

// Built per request because Worker bindings are only available inside a request.
export function createAuth(env: Bindings) {
  const db = createDb(env.DB);
  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.APP_URL,
    basePath: "/api/auth",
    trustedOrigins: [env.APP_URL],
    database: drizzleAdapter(db, { provider: "sqlite", schema }),
    emailAndPassword: { enabled: true },
    // Removing a member deletes the row for good, and the sales a register still has to send for
    // that seller would then be rejected and lost.
    disabledPaths: ["/organization/remove-member", "/organization/leave"],
    // Every business table cascades from the organization, so deleting one would erase its
    // stores, registers and sale notes for good.
    plugins: [organization({ disableOrganizationDeletion: true })],
    // `__Host-` instead of Better Auth's `__Secure-`: another Worker under the same workers.dev
    // subdomain could plant a `__Secure-` cookie, and the ERP sign-in trusts this session.
    ...(env.APP_URL.startsWith("https://") && {
      advanced: {
        useSecureCookies: false,
        cookiePrefix: "__Host-better-auth",
        defaultCookieAttributes: { secure: true },
      },
    }),
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            if (session.activeOrganizationId) return { data: session };
            const activeOrganizationId = await defaultOrganizationId(db, session.userId);
            return { data: { ...session, activeOrganizationId } };
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * Session of the request. It never extends it: that needs a new cookie in the answer, which only
 * `/api/auth/get-session` sends (the panel calls it on every page load). Otherwise the row would
 * outlive the cookie, and a later sign-out would leave it, and its ERP session, open.
 */
export function getSession(c: Context<AppEnv>) {
  return createAuth(c.env).api.getSession({ headers: c.req.raw.headers, query: { disableRefresh: true } });
}
