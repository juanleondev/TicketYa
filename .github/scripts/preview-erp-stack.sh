#!/usr/bin/env bash
# Deploys or deletes the ERP part of a pull request's preview: a Neon branch `pr-<n>` of the staging
# project, a Hyperdrive configuration and the ticketya-erp-*-pr-<n> Workers.
#
#   preview-erp-stack.sh up <pr-number>     create what is missing, migrate and deploy
#   preview-erp-stack.sh down <pr-number>   delete the Workers, the configuration and the branch
#
# Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, NEON_API_KEY and NEON_PROJECT_ID; `up` also
# GH_TOKEN and GITHUB_REPOSITORY, to find previews of closed pull requests. `up` rewrites the
# `preview` env of the wrangler.jsonc files: run it on a throwaway checkout.
#
# The repository and its logs are public: connection strings are masked and never printed.
set -euo pipefail

action=${1:?usage: preview-erp-stack.sh up|down <pr-number>}
pr=${2:?usage: preview-erp-stack.sh up|down <pr-number>}
[[ $pr =~ ^[0-9]+$ ]] || { echo "Invalid PR number: $pr" >&2; exit 1; }

root=$(cd "$(dirname "$0")/../.." && pwd)
neon_api=${NEON_API_URL:-https://console.neon.tech/api/v2}/projects/$NEON_PROJECT_ID
cloudflare_api=${CLOUDFLARE_API_URL:-https://api.cloudflare.com/client/v4}/accounts/$CLOUDFLARE_ACCOUNT_ID
branch_limit=${NEON_BRANCH_LIMIT:-10} # per project, on Neon Free
database=erp
app_role=erp_app
retry_delay=${RETRY_DELAY:-2}

errors=$(mktemp)
new_branch=""
# A copy of staging that never got to work is deleted, even if the job is cancelled: the next run
# would reuse it, without what was missing in staging.
finish() {
  local status=$?
  rm -f "$errors"
  [ -z "$new_branch" ] || neon DELETE "/branches/$new_branch" >/dev/null || true
  exit "$status"
}
trap finish EXIT

fail() { echo "::error title=ERP preview::$1" >&2; exit 1; }

# request <token> <method> <url> [json]: prints the body. Waits while Neon runs another operation
# (423) or limits the rate (429). Returns 44 when it does not exist.
request() {
  local token=$1 method=$2 url=$3 data=${4-} attempt response status body
  for attempt in 1 2 3 4 5 6; do
    # The token and the data go through stdin and not the arguments, which other processes can read.
    response=$(printf 'header = "Authorization: Bearer %s"\n' "$token" |
      curl -sS --max-time 60 -K - -X "$method" -H "Content-Type: application/json" \
        ${data:+--data-binary @<(printf '%s' "$data")} -w '\n%{http_code}' "$url") || return 1
    status=${response##*$'\n'}
    body=${response%$'\n'*}
    case "$status" in
      2??) printf '%s' "$body"; return 0 ;;
      404) echo "$method ${url%%\?*} answered 404" >&2; return 44 ;;
      423 | 429) sleep $((retry_delay * attempt)) ;;
      *) break ;;
    esac
  done
  echo "$method ${url%%\?*} answered $status: $(jq -r '.message // (.errors // [] | map(.message) | join("; "))' <<<"$body" 2>/dev/null)" >&2
  return 1
}
neon() { request "$NEON_API_KEY" "$1" "$neon_api$2" "${3-}"; }
cloudflare() { request "$CLOUDFLARE_API_TOKEN" "$1" "$cloudflare_api$2" "${3-}"; }

branches() { neon GET "/branches?limit=100" | jq -r '.branches[].name'; }
branch_id() { neon GET "/branches?limit=100" | jq -r --arg name "pr-$1" '.branches[] | select(.name == $name) | .id'; }
hyperdrive_id() {
  cloudflare GET "/hyperdrive/configs?per_page=100" |
    jq -r --arg name "ticketya-erp-pr-$1" '.result[] | select(.name == $name) | .id'
}

# Deletes something; already gone is fine.
remove() {
  local status=0
  "$@" >/dev/null 2>"$errors" || status=$?
  [ "$status" -eq 0 ] || [ "$status" -eq 44 ] || { cat "$errors" >&2; return 1; }
}

# Safe to run again. The web Worker goes first, because it is bound to the API; the
# configuration goes after the Worker that uses it.
down() {
  local n=$1 failed=0 id
  remove cloudflare DELETE "/workers/scripts/ticketya-erp-web-pr-$n?force=true" || failed=1
  remove cloudflare DELETE "/workers/scripts/ticketya-erp-api-pr-$n?force=true" || failed=1
  if id=$(hyperdrive_id "$n"); then
    [ -z "$id" ] || remove cloudflare DELETE "/hyperdrive/configs/$id" || failed=1
  else failed=1; fi
  # The branch goes last, and only if the rest is gone: it is how a leftover is found later.
  [ "$failed" -eq 0 ] || return 1
  if id=$(branch_id "$n"); then
    [ -z "$id" ] || remove neon DELETE "/branches/$id" || failed=1
  else failed=1; fi
  return "$failed"
}

# Previews whose pull request is closed, for example because its cleanup failed. Only a branch
# named exactly `pr-<n>` is ever deleted.
clean_leftovers() {
  local name n state
  while read -r name; do
    [[ $name =~ ^pr-([0-9]+)$ ]] || continue
    n=${BASH_REMATCH[1]}
    [ "$n" != "$pr" ] || continue
    state=$(gh api "repos/$GITHUB_REPOSITORY/pulls/$n" --jq .state) || continue
    [ "$state" = closed ] || continue
    echo "Deleting the preview left by the closed pull request #$n"
    down "$n" || echo "::warning::Could not delete all of the ERP preview of #$n."
  done <<<"$1"
}

create_branch() {
  local list count response operation status
  list=$(branches)
  clean_leftovers "$list"
  list=$(branches)
  count=$(grep -c . <<<"$list" || true)
  if [ "$count" -ge "$branch_limit" ]; then
    fail "The Neon project has $count branches and its plan allows $branch_limit: $(paste -sd, - <<<"$list" | sed 's/,/, /g'). Close a pull request with an ERP preview, or delete a branch in Neon, and run this job again."
  fi
  response=$(neon POST /branches "$(jq -n --arg name "pr-$pr" '{branch: {name: $name}, endpoints: [{type: "read_write"}]}')") ||
    fail "Neon did not create the branch pr-$pr."
  new_branch=$(jq -r .branch.id <<<"$response")
  for operation in $(jq -r '.operations[].id' <<<"$response"); do
    for _ in $(seq 60); do
      status=$(neon GET "/operations/$operation" | jq -r .operation.status)
      case "$status" in
        finished | skipped) break ;;
        failed | cancelled) fail "Neon could not prepare the branch pr-$pr." ;;
      esac
      sleep "$retry_delay"
    done
  done
}

# Leaves the connection string of the owner role in `uri`.
prepare_database() {
  local branch owner password
  branch=$(branch_id "$pr")
  if [ -z "$branch" ]; then
    create_branch
    branch=$(branch_id "$pr")
  fi
  owner=$(neon GET "/branches/$branch/databases" | jq -r --arg name "$database" '.databases[] | select(.name == $name) | .owner_name')
  [ -n "$owner" ] || fail "The staging project has no database \"$database\" (see packages/erp-db/README.md)."
  uri=$(neon GET "/connection_uri?branch_id=$branch&database_name=$database&role_name=$owner&pooled=false" | jq -r .uri)
  echo "::add-mask::$uri"
  password=${uri#*://*:}
  echo "::add-mask::${password%%@*}"
}

# `--dir` and not `--filter`, which would hide the exit code.
migrate() { ERP_DATABASE_URL_PREVIEW=$uri pnpm --dir "$root/packages/erp-db" run db:migrate:preview "$@"; }

up() {
  local uri existing password host origin config id app status=0
  existing=$(branch_id "$pr")
  prepare_database
  # A new copy may have migrations of staging that this checkout lacks; a preview that already
  # worked must match the pull request exactly.
  migrate ${existing:+--exact} || status=$?
  if [ -n "$existing" ] && [ "$status" -eq 3 ]; then
    # The pull request changed or removed a migration that this preview already had.
    echo "::warning title=ERP preview::The migrations do not fit the preview's database. Starting again from a copy of staging; what was entered in this preview is lost."
    neon DELETE "/branches/$existing" >/dev/null
    prepare_database
    migrate
  elif [ "$status" -ne 0 ]; then
    fail "The migrations failed. The database of the preview was not touched."
  fi

  # The API connects with the role that cannot delete, as in staging. A branch inherits its
  # password from staging, so each preview gets its own.
  password=$(openssl rand -hex 24)
  echo "::add-mask::$password"
  psql "$uri" -X -q -v ON_ERROR_STOP=1 <<<"ALTER ROLE $app_role PASSWORD '$password';" ||
    fail "Could not set the password of the role $app_role. Create it in the staging project (see packages/erp-db/README.md)."

  host=${uri#*@}
  host=${host%%/*}
  origin=$(jq -n --arg host "${host%%:*}" --arg database "$database" --arg user "$app_role" --arg password "$password" \
    '{scheme: "postgres", host: $host, port: 5432, database: $database, user: $user, password: $password}')
  # Caching stays disabled: stock and numbering must never be stale.
  config=$(jq -n --arg name "ticketya-erp-pr-$pr" --argjson origin "$origin" '{name: $name, origin: $origin, caching: {disabled: true}}')
  id=$(hyperdrive_id "$pr")
  if [ -n "$id" ]; then
    cloudflare PATCH "/hyperdrive/configs/$id" "$config" >/dev/null
  else
    id=$(cloudflare POST /hyperdrive/configs "$config" | jq -r .result.id) ||
      fail "Cloudflare did not create the Hyperdrive configuration. The Free plan allows 10 per account."
  fi
  new_branch=""

  # The API goes first: the web Worker's service binding points at it.
  for app in erp-api erp-web; do
    [ -f "$root/apps/$app/wrangler.jsonc" ] || continue
    sed -i -e "s/pr-xxx/pr-$pr/g" -e "s/__ERP_PREVIEW_HYPERDRIVE_ID__/$id/" "$root/apps/$app/wrangler.jsonc"
  done
  for app in erp-api erp-web; do
    [ -f "$root/apps/$app/wrangler.jsonc" ] || continue
    pnpm --filter "@ticketya/$app" run deploy:preview
  done
}

case "$action" in
  up) up ;;
  down) down "$pr" ;;
  *) echo "Unknown action: $action (expected up or down)" >&2; exit 1 ;;
esac
