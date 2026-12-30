#!/usr/bin/env bash
# Deploys or deletes the isolated preview stack of one pull request:
# ticketya-api-pr-<n> and ticketya-web-pr-<n> Workers, a D1 database and its queues.
#
#   preview-stack.sh up <pr-number>     create missing resources, migrate and deploy; a new
#                                       database starts with a copy of the staging data
#   preview-stack.sh bind-erp <pr-number>   deploy the API again, once the PR has an ERP preview
#   preview-stack.sh down <pr-number>   delete the Workers, the database and the queues
#
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID. `up` and `bind-erp` rewrite the `pr-xxx` and
# `__PREVIEW_*_ID__` placeholders of the `preview` env in both wrangler.jsonc files, so run
# it on a throwaway checkout (CI) and do not commit the result.
set -euo pipefail

action=${1:?usage: preview-stack.sh up|bind-erp|down <pr-number>}
pr=${2:?usage: preview-stack.sh up|bind-erp|down <pr-number>}
[[ $pr =~ ^[0-9]+$ ]] || { echo "Invalid PR number: $pr" >&2; exit 1; }

root=$(cd "$(dirname "$0")/../.." && pwd)
api_worker="ticketya-api-pr-$pr"
web_worker="ticketya-web-pr-$pr"
database="ticketya-pr-$pr"
# The API consumes the first two and only produces for the third, which the ERP reads.
consumed_queues=("ticketya-ingest-pr-$pr" "ticketya-sales-dlq-pr-$pr")
queues=("${consumed_queues[@]}" "ticketya-sales-pr-$pr")
# Shared by every preview (see the `preview` env in apps/api/wrangler.jsonc).
kv_namespace="ticketya-preview-config"
bucket="ticketya-preview-files"

export WRANGLER_SEND_METRICS=false
wrangler() { (cd "$root/apps/api" && node_modules/.bin/wrangler "$@"); }

d1_id() { wrangler d1 list --json | jq -r --arg name "$database" '.[] | select(.name == $name) | .uuid'; }
kv_id() { wrangler kv namespace list | jq -r --arg title "$kv_namespace" '.[] | select(.title == $title) | .id'; }
# `secret list` fails only when the Worker does not exist.
worker_exists() { wrangler secret list --name "$1" >/dev/null 2>&1; }
queue_exists() { wrangler queues info "$1" >/dev/null 2>&1; }

# Fills the placeholders of the `preview` env from pristine copies of both configs, so it can
# run again after the database is recreated.
configure() {
  local app config database_id kv_namespace_id
  database_id=$(d1_id)
  kv_namespace_id=$(kv_id)
  for app in api web; do
    config="$root/apps/$app/wrangler.jsonc"
    [ -f "$config.orig" ] || cp "$config" "$config.orig"
    sed -e "s/pr-xxx/pr-$pr/g" -e "s/__PREVIEW_D1_ID__/$database_id/" -e "s/__PREVIEW_KV_ID__/$kv_namespace_id/" \
      "$config.orig" >"$config"
  done
}

migrate() { pnpm --filter @ticketya/api run db:migrate:preview; }

# Tables copied from staging: SQLite and D1 internals, the FTS5 index (D1 cannot export
# virtual tables; the product triggers rebuild it on insert) and the sessions and verification
# tokens tied to staging are left out.
tables_query="SELECT name FROM sqlite_master WHERE type = 'table'
  AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name NOT GLOB 'product_fts*'
  AND name NOT IN ('d1_migrations', 'session', 'verification', 'erp_session')"
tables() { wrangler d1 execute DB --remote --env "$1" --json --command "$tables_query" | jq -r '.[0].results[].name' | LC_ALL=C sort; }

# Every table, parents before children, from a local database with this branch's migrations.
table_order() {
  wrangler d1 migrations apply DB --local >/dev/null &&
    wrangler d1 execute DB --local --json --command "SELECT m.name AS child, coalesce(f.\"table\", m.name) AS parent
      FROM sqlite_master m LEFT JOIN pragma_foreign_key_list(m.name) f WHERE m.type = 'table'" |
    jq -r '.[0].results[] | "\(.parent) \(.child)"' | tsort
}

# Copies the staging rows into the preview database, whose schema comes from this branch's
# migrations. Only tables that exist in both are copied. The export makes the staging
# database unavailable for a few seconds.
seed_from_staging() {
  local dump sorted order table status
  local args=()
  while read -r table; do args+=(--table "$table"); done < <(LC_ALL=C comm -12 <(tables staging) <(tables preview))
  [ ${#args[@]} -gt 0 ] || return 1
  order=$(table_order) || return 1
  dump=$(mktemp) && sorted=$(mktemp) || return 1
  # stdout carries a signed download URL for the dump: keep it out of the (public) CI logs.
  wrangler d1 export DB --remote --env staging --no-schema --skip-confirmation --output "$dump" "${args[@]}" >/dev/null &&
    {
      # The dump has one INSERT per line, sorted by table name. The remote import ignores
      # `defer_foreign_keys`, so reorder the rows to insert parents before children.
      echo "PRAGMA defer_foreign_keys = true;"
      for table in $order; do grep "^INSERT INTO \"$table\" (" "$dump" || true; done
    } >"$sorted" &&
    [ "$(grep -c '^INSERT INTO ' "$sorted")" -eq "$(grep -c '^INSERT INTO ' "$dump")" ] &&
    wrangler d1 execute DB --remote --env preview --yes --file "$sorted"
  status=$?
  rm -f "$dump" "$sorted"
  return "$status"
}

# First column of a query on the preview database, one value per line.
query() { wrangler d1 execute DB --remote --env preview --json --command "$1" | jq -r '.[0].results[] | [.[]][0]'; }

# Says why the existing preview database cannot be used, or nothing when it can. A migration that
# fails is not a reason: staging would fail too, so the job must.
stale() {
  local names users name
  names=$(tables preview) || return 1
  users=0
  if grep -qx user <<<"$names"; then users=$(query "SELECT count(*) FROM user") || return 1; fi
  # No one can sign in: the first deploy never finished, or its copy of staging failed.
  [ "$users" -gt 0 ] || { echo "It has no users."; return; }
  names=$(query "SELECT name FROM d1_migrations") || return 1
  while read -r name; do
    [ -f "$root/packages/db/migrations/$name" ] || { echo "It has the migration $name, which this branch renamed or removed."; return; }
  done <<<"$names"
}

new_database() { wrangler d1 create "$database" --update-config=false; }

up() {
  local is_new=false reason queue
  if [ -z "$(d1_id)" ]; then
    new_database
    is_new=true
  fi
  [ -n "$(kv_id)" ] || wrangler kv namespace create "$kv_namespace" --update-config=false
  for queue in "${queues[@]}"; do queue_exists "$queue" || wrangler queues create "$queue"; done
  wrangler r2 bucket info "$bucket" >/dev/null 2>&1 || wrangler r2 bucket create "$bucket"

  configure
  if ! $is_new; then
    reason=$(stale)
    if [ -n "$reason" ]; then
      echo "::warning::This preview starts again from a copy of staging. $reason"
      wrangler d1 delete "$database" --skip-confirmation
      new_database
      is_new=true
      configure
    fi
  fi
  migrate
  # Pushes keep the preview's data; only a new database gets the staging copy. If the copy
  # fails (for example, the branch drops a column staging still has), start empty instead.
  if $is_new && ! seed_from_staging; then
    echo "::warning::Could not copy the staging data; this preview starts with an empty database."
    wrangler d1 delete "$database" --skip-confirmation
    new_database
    configure
    migrate
  fi

  # The ERP's preview calls this API with the same secret. The secrets file only adds or replaces.
  # Global, not local: the EXIT trap runs after `up` returns.
  secrets_file=$(mktemp)
  trap 'rm -f "$secrets_file"' EXIT
  local erp_secret
  erp_secret=$("$root/.github/scripts/preview-erp-secret.sh" "$pr")
  echo "::add-mask::$erp_secret"
  jq -n --arg secret "$erp_secret" '{ERP_SERVICE_SECRET: $secret}' >"$secrets_file"
  # Better Auth needs a secret. Set it only on the first deploy so pushes keep sessions alive.
  if ! wrangler secret list --env preview 2>/dev/null | jq -e 'any(.[]; .name == "BETTER_AUTH_SECRET")' >/dev/null 2>&1; then
    jq -n --arg erp "$erp_secret" --arg auth "$(openssl rand -base64 32)" \
      '{ERP_SERVICE_SECRET: $erp, BETTER_AUTH_SECRET: $auth}' >"$secrets_file"
  fi

  "$root/.github/scripts/bind-erp.sh" "ticketya-erp-api-pr-$pr"
  # The API goes first: the web Worker's service binding points at it.
  pnpm --filter @ticketya/api run deploy:preview --secrets-file "$secrets_file"
  pnpm --filter @ticketya/web run deploy:preview
}

# The first ERP preview of a PR is deployed after its API, because each one binds to the other.
bind_erp() {
  configure
  "$root/.github/scripts/bind-erp.sh" "ticketya-erp-api-pr-$pr"
  pnpm --filter @ticketya/api run deploy:preview
}

# Safe to re-run: resources that are already gone are skipped.
down() {
  local failed=0 queue
  # The web Worker goes first: it depends on the API Worker through its service binding.
  if worker_exists "$web_worker"; then wrangler delete "$web_worker" --force || failed=1; fi
  # Cloudflare refuses to delete a queue's consumer Worker, and a queue still bound to a Worker.
  # A Worker that is not the consumer (its last deploy failed) is fine: what follows would tell.
  if worker_exists "$api_worker"; then
    for queue in "${consumed_queues[@]}"; do
      if queue_exists "$queue"; then wrangler queues consumer remove "$queue" "$api_worker" || true; fi
    done
  fi
  if worker_exists "$api_worker"; then wrangler delete "$api_worker" --force || failed=1; fi
  for queue in "${queues[@]}"; do
    if queue_exists "$queue"; then wrangler queues delete "$queue" || failed=1; fi
  done
  if [ -n "$(d1_id)" ]; then wrangler d1 delete "$database" --skip-confirmation || failed=1; fi
  return "$failed"
}

case "$action" in
  up) up ;;
  bind-erp) bind_erp ;;
  down) down ;;
  *) echo "Unknown action: $action (expected up, bind-erp or down)" >&2; exit 1 ;;
esac
