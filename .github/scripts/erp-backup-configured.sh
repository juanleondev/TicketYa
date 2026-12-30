#!/usr/bin/env bash
# Prints `true` when backups can run, or `false` and a notice while none of their settings exists.
# If only some are missing it fails: a backup that stops must never look like one not set up yet.
set -euo pipefail

names=(ERP_BACKUP_DATABASE_URL BACKUP_AGE_RECIPIENT BACKUP_S3_ENDPOINT BACKUP_BUCKET AWS_ACCESS_KEY_ID
  AWS_SECRET_ACCESS_KEY NEON_API_KEY NEON_PROJECT_ID)
missing=()
for name in "${names[@]}"; do [ -n "${!name:-}" ] || missing+=("$name"); done

if [ ${#missing[@]} -eq 0 ]; then
  echo true
elif [ ${#missing[@]} -eq ${#names[@]} ]; then
  notice="The ERP has no backups yet: the environment erp-backup is empty. See docs/erp/backups.md."
  echo "::notice title=ERP backups not set up::$notice" >&2
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "$notice" >>"$GITHUB_STEP_SUMMARY"
  echo false
else
  echo "::error title=ERP backups::Missing in the environment erp-backup: ${missing[*]}" >&2
  exit 1
fi
