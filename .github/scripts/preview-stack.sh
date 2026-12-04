#!/usr/bin/env bash
# Deploys or deletes the isolated preview stack of one pull request:
# ticketya-api-pr-<n> and ticketya-web-pr-<n> Workers, a D1 database and an ingest queue.
#
#   preview-stack.sh up <pr-number>     create missing resources, migrate and deploy
#   preview-stack.sh down <pr-number>   delete the Workers, the database and the queue
#
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID. `up` rewrites the `pr-xxx` and
# `__PREVIEW_*_ID__` placeholders of the `preview` env in both wrangler.jsonc files, so run
# it on a throwaway checkout (CI) and do not commit the result.
set -euo pipefail

action=${1:?usage: preview-stack.sh up|down <pr-number>}
pr=${2:?usage: preview-stack.sh up|down <pr-number>}
[[ $pr =~ ^[0-9]+$ ]] || { echo "Invalid PR number: $pr" >&2; exit 1; }

root=$(cd "$(dirname "$0")/../.." && pwd)
api_worker="ticketya-api-pr-$pr"
web_worker="ticketya-web-pr-$pr"
database="ticketya-pr-$pr"
queue="ticketya-ingest-pr-$pr"
# Shared by every preview (see the `preview` env in apps/api/wrangler.jsonc).
kv_namespace="ticketya-preview-config"
bucket="ticketya-preview-files"

export WRANGLER_SEND_METRICS=false
wrangler() { (cd "$root/apps/api" && node_modules/.bin/wrangler "$@"); }

d1_id() { wrangler d1 list --json | jq -r --arg name "$database" '.[] | select(.name == $name) | .uuid'; }
kv_id() { wrangler kv namespace list | jq -r --arg title "$kv_namespace" '.[] | select(.title == $title) | .id'; }

up() {
  [ -n "$(d1_id)" ] || wrangler d1 create "$database" --update-config=false
  [ -n "$(kv_id)" ] || wrangler kv namespace create "$kv_namespace" --update-config=false
  wrangler queues info "$queue" >/dev/null 2>&1 || wrangler queues create "$queue"
  wrangler r2 bucket info "$bucket" >/dev/null 2>&1 || wrangler r2 bucket create "$bucket"

  local database_id kv_namespace_id
  database_id=$(d1_id)
  kv_namespace_id=$(kv_id)
  sed -i.bak -e "s/pr-xxx/pr-$pr/g" -e "s/__PREVIEW_D1_ID__/$database_id/" -e "s/__PREVIEW_KV_ID__/$kv_namespace_id/" \
    "$root/apps/api/wrangler.jsonc" "$root/apps/web/wrangler.jsonc"
  rm -f "$root"/apps/{api,web}/wrangler.jsonc.bak

  pnpm --filter @ticketya/api run db:migrate:preview

  # Better Auth needs a secret. Set it only on the first deploy so pushes keep sessions alive.
  # Global, not local: the EXIT trap runs after `up` returns.
  secrets_file=""
  if ! wrangler secret list --env preview | jq -e 'any(.[]; .name == "BETTER_AUTH_SECRET")' >/dev/null 2>&1; then
    secrets_file=$(mktemp)
    trap 'rm -f "$secrets_file"' EXIT
    jq -n --arg secret "$(openssl rand -base64 32)" '{BETTER_AUTH_SECRET: $secret}' >"$secrets_file"
  fi

  # The API goes first: the web Worker's service binding points at it.
  pnpm --filter @ticketya/api run deploy:preview ${secrets_file:+--secrets-file "$secrets_file"}
  pnpm --filter @ticketya/web run deploy:preview
}

down() {
  local failed=0
  # The web Worker goes first: it depends on the API Worker through its service binding.
  wrangler delete "$web_worker" --force || failed=1
  wrangler delete "$api_worker" --force || failed=1
  wrangler queues delete "$queue" || failed=1
  if [ -n "$(d1_id)" ]; then wrangler d1 delete "$database" --skip-confirmation || failed=1; fi
  return "$failed"
}

case "$action" in
  up) up ;;
  down) down ;;
  *) echo "Unknown action: $action (expected up or down)" >&2; exit 1 ;;
esac
