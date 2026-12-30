#!/usr/bin/env bash
# Backs up the ERP database: dumps it, encrypts it, uploads it to the private bucket and proves
# that what was uploaded can be restored, by restoring it and comparing every table.
#
#   erp-backup.sh
#
# Needs the variables of erp-backup-configured.sh, ERP_RESTORE_DATABASE_URL (an empty, throwaway
# Postgres), `age`, the AWS CLI and the Postgres tools. docs/erp/backups.md has the whole picture.
#
# The logs are public: never print rows, counts or connection strings.
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
umask 077

tool() { (cd "$root/packages/erp-db" && node_modules/.bin/tsx scripts/backup.ts "$@"); }
s3() { aws --endpoint-url "$BACKUP_S3_ENDPOINT" s3api "$@"; }

tool create "$work/backup"

# Two keys can open it: the owner's, which is not in GitHub, and one that lives only until this
# script ends, to check the file. The bucket and GitHub together cannot read a backup.
age-keygen -o "$work/check.key" 2>/dev/null
tar -C "$work/backup" -c . |
  age -r "$BACKUP_AGE_RECIPIENT" -r "$(age-keygen -y "$work/check.key")" -o "$work/backup.tar.age"

key="daily/$(date -u +%Y-%m-%dT%H%M%SZ).tar.age"
s3 put-object --bucket "$BACKUP_BUCKET" --key "$key" --body "$work/backup.tar.age" >/dev/null
echo "Uploaded $key"

mkdir "$work/check"
s3 get-object --bucket "$BACKUP_BUCKET" --key "$key" "$work/downloaded.tar.age" >/dev/null
age -d -i "$work/check.key" "$work/downloaded.tar.age" | tar -C "$work/check" -x
ERP_RESTORE_DATABASE_URL=${ERP_RESTORE_DATABASE_URL:?} tool restore "$work/check" --create-roles

# The first good backup of each month is kept for a year.
month="monthly/$(TZ=America/Lima date +%Y-%m)"
# shellcheck disable=SC2016 # the backquotes are JMESPath, not shell
saved=$(s3 list-objects-v2 --bucket "$BACKUP_BUCKET" --prefix "$month" --query 'length(Contents || `[]`)' --output text)
if [ "$saved" = 0 ]; then
  s3 put-object --bucket "$BACKUP_BUCKET" --key "$month.tar.age" --body "$work/backup.tar.age" >/dev/null
  echo "Uploaded $month.tar.age"
fi
