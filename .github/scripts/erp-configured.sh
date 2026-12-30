#!/usr/bin/env bash
# Prints `true` when an environment has what the ERP needs, or `false` and a notice that names what
# is missing. The ERP is built before its cloud accounts exist: until then its deploys and
# previews are skipped instead of failing.
#
#   erp-configured.sh staging|production|preview
#
# Reads the secrets of the environment from variables of the same name.
set -euo pipefail

environment=${1:?usage: erp-configured.sh staging|production|preview}
case "$environment" in
  staging) secrets=(ERP_DATABASE_URL_STAGING) placeholder=__ERP_STAGING_HYPERDRIVE_ID__ ;;
  production) secrets=(ERP_DATABASE_URL_PRODUCTION) placeholder=__ERP_PRODUCTION_HYPERDRIVE_ID__ ;;
  preview) secrets=(NEON_API_KEY NEON_PROJECT_ID) placeholder="" ;;
  *) echo "Unknown environment: $environment" >&2; exit 1 ;;
esac

missing=()
for name in "${secrets[@]}"; do [ -n "${!name:-}" ] || missing+=("the secret $name"); done
config="$(dirname "$0")/../../apps/erp-api/wrangler.jsonc"
if [ -n "$placeholder" ] && grep -q "$placeholder" "$config"; then
  missing+=("the Hyperdrive id ($placeholder in apps/erp-api/wrangler.jsonc)")
fi

if [ ${#missing[@]} -eq 0 ]; then
  echo true
  exit 0
fi

list=$(printf '%s, ' "${missing[@]}")
notice="The ERP was not deployed to $environment. Missing: ${list%, }. See \"ERP deploys\" in the README."
echo "::notice title=ERP not deployed::$notice" >&2
[ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "$notice" >>"$GITHUB_STEP_SUMMARY"
echo false
