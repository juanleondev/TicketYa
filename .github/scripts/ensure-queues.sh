#!/usr/bin/env bash
# Creates the queues of the sales sent to the ERP that an environment does not have yet: a deploy
# fails when a queue of apps/api/wrangler.jsonc does not exist. It never changes or deletes one.
#
#   ensure-queues.sh staging|production
#
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
set -euo pipefail

case "${1:-}" in
  staging) suffix="-staging" ;;
  production) suffix="" ;;
  *) echo "usage: ensure-queues.sh staging|production" >&2; exit 1 ;;
esac

export WRANGLER_SEND_METRICS=false
cd "$(dirname "$0")/../../apps/api"
for queue in "ticketya-sales$suffix" "ticketya-sales-dlq$suffix"; do
  node_modules/.bin/wrangler queues info "$queue" >/dev/null 2>&1 || node_modules/.bin/wrangler queues create "$queue"
done
