#!/usr/bin/env bash
# Prints the commit of `main` that is deployed in staging, or nothing when that is not certain.
#
#   last-deployed.sh <workflow-file>
#
# It is the commit of the last run whose deploy job started, whatever its place in the list: a
# re-run of an old one deploys old code. If that job failed, staging may be half deployed, so
# nothing is printed. Runs that were cancelled while waiting, or that skipped the deploy, do not
# count. Needs GH_TOKEN with `actions: read`.
set -euo pipefail

workflow=${1:?usage: last-deployed.sh <workflow-file>}
api="repos/$GITHUB_REPOSITORY/actions"

find_last() {
  local runs id sha conclusion
  runs=$(gh api "$api/workflows/$workflow/runs?branch=main&status=completed&per_page=50" \
    --jq '.workflow_runs | sort_by(.run_started_at) | reverse | .[] | "\(.id) \(.head_sha)"') || return 1
  while read -r id sha; do
    [ -n "$id" ] || continue
    # Every attempt: a re-run that was cancelled early would hide the attempt that deployed.
    conclusion=$(gh api "$api/runs/$id/jobs?filter=all&per_page=100" \
      --jq '[.jobs[] | select((.name | startswith("Deploy ")) and .conclusion != "skipped" and (.steps | length > 0))]
        | sort_by(.started_at) | last.conclusion // empty') || return 1
    [ -n "$conclusion" ] || continue
    [ "$conclusion" != success ] || echo "$sha"
    return 0
  done <<<"$runs"
}

find_last || echo "::warning::Could not read the last deploy; deploying everything." >&2
