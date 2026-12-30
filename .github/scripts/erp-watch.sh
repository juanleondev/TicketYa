#!/usr/bin/env bash
# Prints one line per problem, or nothing: the last backup is missing or old, or the Neon project has
# used 80 % of what its plan allows. It never connects to the database, so Neon keeps sleeping.
#
# Needs the variables of erp-backup-configured.sh. The limits are those of Neon Free; change them
# with the repository variables of the same name after moving to another plan.
set -euo pipefail

# The night's copy starts at 04:30 UTC. Until 3 hours after 04:00, the one of the night before counts.
now=$(date +%s)
since=${BACKUP_SINCE:-$(((now - 7 * 3600) / 86400 * 86400 + 4 * 3600))}
alert_percent=${NEON_ALERT_PERCENT:-80}

# shellcheck disable=SC2016 # the backquotes are JMESPath, not shell
last=$(aws --endpoint-url "$BACKUP_S3_ENDPOINT" s3api list-objects-v2 --bucket "$BACKUP_BUCKET" --prefix daily/ \
  --query 'sort_by(Contents || `[]`, &LastModified)[-1].LastModified' --output text)
if [ -z "$last" ] || [ "$last" = None ]; then
  echo "There is no backup of the ERP."
else
  time=$(date -d "$last" +%s)
  [ "$time" -ge "$since" ] || echo "There is no backup from last night. The last one is $(((now - time) / 3600)) hours old."
fi

neon() {
  printf 'header = "Authorization: Bearer %s"\n' "$NEON_API_KEY" |
    curl -sS --fail --max-time 60 --retry 3 -K - "${NEON_API_URL:-https://console.neon.tech/api/v2}/projects/$NEON_PROJECT_ID$1"
}
if ! project=$(neon ""); then
  echo "Neon did not say how much of the plan is used: check NEON_API_KEY and NEON_PROJECT_ID."
  exit 0
fi

# <name> <used> <limit> <units of `used` in one of the limit>. A field Neon stops sending is a problem, not a zero.
usage() {
  local percent
  if [ "$2" = null ]; then
    echo "Neon no longer reports the $1: check it in its console and fix .github/scripts/erp-watch.sh."
    return
  fi
  percent=$(jq -n --argjson used "$2" --argjson limit "$3" --argjson unit "$4" '$used / ($limit * $unit) * 100 | floor')
  [ "$percent" -lt "$alert_percent" ] || echo "Neon: $percent % of the $1 of the plan is used."
}
field() { jq ".project.$1" <<<"$project"; }
usage "compute hours of this month" "$(field compute_time_seconds)" "${NEON_LIMIT_CU_HOURS:-100}" 3600
usage "network transfer of this month" "$(field data_transfer_bytes)" "${NEON_LIMIT_TRANSFER_GB:-5}" 1000000000
# The limit is for each branch, and only the default one has the data of the ERP. An empty database
# already takes some MB, so a zero is a field that Neon no longer fills.
if branches=$(neon /branches); then
  storage=$(jq '[.branches[] | select(.default)][0].logical_size | if . == 0 then null else . end' <<<"$branches")
  usage "storage" "$storage" "${NEON_LIMIT_STORAGE_GB:-1}" 1000000000
else
  echo "Neon did not say how much storage is used."
fi
