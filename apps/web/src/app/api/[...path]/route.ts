import { getCloudflareContext } from "@opennextjs/cloudflare";

const DEV_ALLOWED_HOSTS = new Set(
  process.env.NODE_ENV === "development" ? (process.env.DEV_ALLOWED_ORIGINS?.split(",").filter(Boolean) ?? []) : [],
);

/**
 * `next dev` only: the local API Worker rejects an `Origin` other than localhost, so requests
 * from a phone on the LAN (a host in `DEV_ALLOWED_ORIGINS`) are sent without it. Their routes
 * use bearer tokens, not cookies, so nothing relies on that header.
 */
function forwardedHeaders(request: Request): Headers {
  const headers = new Headers(request.headers);
  const origin = headers.get("origin");
  if (origin && DEV_ALLOWED_HOSTS.has(new URL(origin).hostname)) headers.delete("origin");
  return headers;
}

// Forwards every /api/* request to the Hono API Worker via service binding.
async function proxy(request: Request) {
  const { env } = await getCloudflareContext({ async: true });
  // OpenNext's Request wrapper only accepts a URL as first argument, so the
  // request is rebuilt from its parts. Bodies are small (JSON, logo <= 256 KB),
  // so buffering avoids stream `duplex` differences between workerd and Node.
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const response = await env.API.fetch(request.url, {
    method: request.method,
    headers: DEV_ALLOWED_HOSTS.size > 0 ? forwardedHeaders(request) : request.headers,
    body: hasBody ? await request.arrayBuffer() : undefined,
    redirect: "manual",
  });
  // Under `next dev` the binding returns Miniflare's Response class, which
  // Next rejects; re-wrapping streams the same body as a native Response.
  return new Response(response.body, response);
}

export { proxy as DELETE, proxy as GET, proxy as PATCH, proxy as POST, proxy as PUT };
