#!/usr/bin/env bash
# Binds TicketYa's API to the ERP API, for its catalog, when the ERP Worker exists: Cloudflare refuses
# a binding to a missing one, and each environment gets its ERP later. It turns on the `ERP_BINDING`
# line of apps/api/wrangler.jsonc that names the Worker, so do not commit the result.
#
#   bind-erp.sh <erp-api-worker>
#
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
set -euo pipefail

worker=${1:?usage: bind-erp.sh <erp-api-worker>}
config="$(dirname "$0")/../../apps/api/wrangler.jsonc"
url=${CLOUDFLARE_API_URL:-https://api.cloudflare.com/client/v4}/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts/$worker/secrets

# The token goes through stdin and not the arguments, which other processes can read.
answer=$(printf 'header = "Authorization: Bearer %s"\n' "$CLOUDFLARE_API_TOKEN" |
  curl -sS --max-time 60 --retry 3 -K - -w '\n%{http_code}' "$url")
status=${answer##*$'\n'}
case "$status" in
  200) ;;
  404) echo "$worker does not exist yet: the ERP cannot be the source of the catalog."; exit 0 ;;
  # Going on would remove the binding from an environment that uses it.
  *) echo "Cloudflare answered $status when asked for $worker." >&2; exit 1 ;;
esac

sed -i "s|// ERP_BINDING \(.*\"service\": \"$worker\",\)|\1|" "$config"
grep -Eq "^ *\"services\": .*\"service\": \"$worker\"," "$config" || { echo "No ERP_BINDING line for $worker in $config" >&2; exit 1; }
echo "Bound to $worker."
