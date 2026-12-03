import { organizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

/**
 * Better Auth client for the admin panel. Same origin: `/api/auth/*` reaches
 * the API Worker through the `/api/[...path]` proxy, so cookies stay first-party.
 */
export const authClient = createAuthClient({
  baseURL: typeof window === "undefined" ? undefined : window.location.origin,
  basePath: "/api/auth",
  plugins: [organizationClient()],
});

export const { signIn, signOut, signUp, useSession } = authClient;
