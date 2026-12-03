import { getCloudflareContext } from "@opennextjs/cloudflare";

// Forwards every /api/* request to the Hono API Worker via service binding.
async function proxy(request: Request) {
  const { env } = await getCloudflareContext({ async: true });
  // OpenNext's Request wrapper only accepts a URL as first argument, so the
  // request is rebuilt from its parts. Bodies are small (JSON, logo <= 256 KB),
  // so buffering avoids stream `duplex` differences between workerd and Node.
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const response = await env.API.fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: hasBody ? await request.arrayBuffer() : undefined,
    redirect: "manual",
  });
  // Under `next dev` the binding returns Miniflare's Response class, which
  // Next rejects; re-wrapping streams the same body as a native Response.
  return new Response(response.body, response);
}

export { proxy as DELETE, proxy as GET, proxy as PATCH, proxy as POST, proxy as PUT };
