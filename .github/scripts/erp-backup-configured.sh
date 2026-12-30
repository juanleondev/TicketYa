#!/usr/bin/env bash
# Prints `true` when backups can run, or `false` and a notice while none of their settings exists.
# If only some are missing, or ERP_BACKUPS_EXPECTED says that they were set up, it fails: a backup
# that stops must never look like one not set up yet.
set -euo pipefail

case "${ERP_BACKUPS_EXPECTED:-false}" in
  true | false) ;;
  *) echo "::error title=ERP backups::ERP_BACKUPS_EXPECTED must be true or false." >&2; exit 1 ;;
esac

names=(ERP_BACKUP_DATABASE_URL BACKUP_AGE_RECIPIENT BACKUP_S3_ENDPOINT BACKUP_BUCKET AWS_ACCESS_KEY_ID
  AWS_SECRET_ACCESS_KEY NEON_API_KEY NEON_PROJECT_ID)
missing=()
for name in "${names[@]}"; do [ -n "${!name:-}" ] || missing+=("$name"); done

if [[ "${BACKUP_AGE_RECIPIENT:-}" == age1pq* ]]; then
  echo "::error title=ERP backups::BACKUP_AGE_RECIPIENT is a post-quantum key, which the age of the runner cannot use. Create it with -pq=false." >&2
  exit 1
fi

if [ ${#missing[@]} -eq 0 ]; then
  echo true
elif [ ${#missing[@]} -eq ${#names[@]} ] && [ "${ERP_BACKUPS_EXPECTED:-}" != true ]; then
  notice="The ERP has no backups yet: the environment erp-backup is empty. See docs/erp/backups.md."
  echo "::notice title=ERP backups not set up::$notice" >&2
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "$notice" >>"$GITHUB_STEP_SUMMARY"
  echo false
else
  # The scripts use the AWS CLI's names; the secrets start with BACKUP_.
  echo "::error title=ERP backups::Missing in the environment erp-backup: ${missing[*]/#AWS_/BACKUP_}" >&2
  exit 1
fi
