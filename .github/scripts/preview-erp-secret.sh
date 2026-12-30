#!/usr/bin/env bash
# Prints the ERP_SERVICE_SECRET of a pull request's preview. Both API Workers need the same value and
# are deployed by different jobs, so it is computed from a secret both have instead of being stored.
#
#   preview-erp-secret.sh <pr-number>
set -euo pipefail

pr=${1:?usage: preview-erp-secret.sh <pr-number>}
printf 'erp-service-secret:pr-%s:%s' "$pr" "${CLOUDFLARE_API_TOKEN:?}" | sha256sum | cut -d ' ' -f 1
