#!/usr/bin/env bash
# Prints the commit of `main` that a deploy workflow last finished with, or nothing.
#
#   last-deployed.sh <workflow-file>
#
# Comparing with it, instead of with the previous push, never loses a change: GitHub cancels a
# waiting deploy when a newer one arrives, and a deploy can fail. A successful run that skipped
# the deploy also counts, because nothing had changed until its commit.
# Needs GH_TOKEN with `actions: read`.
set -euo pipefail

gh api "repos/$GITHUB_REPOSITORY/actions/workflows/${1:?usage: last-deployed.sh <workflow-file>}/runs?branch=main&status=success&per_page=1" \
  --jq '.workflow_runs[0].head_sha // empty' ||
  echo "::warning::Could not read the last deploy; deploying everything." >&2
