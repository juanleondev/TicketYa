/**
 * `next` of the login page: where to go on after signing in. Only the ERP sends one, always this
 * path (see docs/ERP.md, section 6). Anything else is ignored: a link could send people anywhere.
 */
export function erpSignInPath(search: string): string | null {
  const next = new URLSearchParams(search).get("next");
  return next && /^\/api\/v1\/erp\/authorize\?state=[\w-]{43}$/.test(next) ? next : null;
}
