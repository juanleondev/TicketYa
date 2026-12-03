import { getCloudflareContext } from "@opennextjs/cloudflare";

// Forwards every /api/* request to the Hono API Worker via service binding.
async function proxy(request: Request) {
  const { env } = await getCloudflareContext({ async: true });
  const response = await env.API.fetch(new Request(request));
  // Under `next dev` the binding returns Miniflare's Response class, which
  // Next rejects; re-wrapping streams the same body as a native Response.
  return new Response(response.body, response);
}

export { proxy as DELETE, proxy as GET, proxy as PATCH, proxy as POST, proxy as PUT };
