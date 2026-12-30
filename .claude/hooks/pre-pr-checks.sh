#!/usr/bin/env bash
# PreToolUse hook: run format/lint, typecheck and tests before `gh pr create`.
# The Checks workflow runs them again on the pull request; this finds the errors before it exists.
# Exit 2 blocks the tool call and feeds stderr back to Claude.
set -uo pipefail

cmd=$(jq -r '.tool_input.command // ""')
case "$cmd" in
  *"gh pr create"*) ;;
  *) exit 0 ;;
esac

cd "${CLAUDE_PROJECT_DIR:-$(pwd)}" || exit 0
export NEXT_TELEMETRY_DISABLED=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 TURBO_UI=false

log=$(mktemp -t pre-pr-checks.XXXXXX)
shim_dir=$(mktemp -d -t pre-pr-checks-bin.XXXXXX)
trap 'rm -rf "$log" "$shim_dir"' EXIT

# Turbo needs a `pnpm` binary on PATH; fall back to a corepack shim.
if ! command -v pnpm >/dev/null 2>&1; then
  printf '#!/bin/sh\nexec corepack pnpm "$@"\n' >"$shim_dir/pnpm"
  chmod +x "$shim_dir/pnpm"
  export PATH="$shim_dir:$PATH"
fi
pnpm=(pnpm)

run() {
  local name=$1
  shift
  if ! "$@" >"$log" 2>&1; then
    {
      echo "Pre-PR check failed: $name ($*)"
      echo "Fix the issues and retry the PR creation. Last 60 lines of output:"
      tail -n 60 "$log"
    } >&2
    exit 2
  fi
}

[ -d node_modules ] || run "install" "${pnpm[@]}" install --frozen-lockfile
run "format + lint" "${pnpm[@]}" lint
run "typecheck + test" "${pnpm[@]}" turbo run typecheck test

exit 0
