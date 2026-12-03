#!/usr/bin/env bash
# SessionStart hook: fetch the latest origin/main and fast-forward local main.
# Never blocks the session: any failure is reported and the script exits 0.
set -uo pipefail

cd "${CLAUDE_PROJECT_DIR:-$(pwd)}" || exit 0
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0

# Fail fast instead of hanging on credential/passphrase prompts.
export GIT_TERMINAL_PROMPT=0
export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes -o ConnectTimeout=10}"

if ! git fetch origin main --quiet 2>/dev/null; then
  echo '{"systemMessage": "sync-main: could not fetch origin/main (offline or auth issue)"}'
  exit 0
fi

msg="origin/main fetched"

# Find the worktree (if any) that has main checked out.
main_wt=$(git worktree list --porcelain | awk '
  /^worktree / { wt = substr($0, 10) }
  $0 == "branch refs/heads/main" { print wt; exit }')

if [ -z "$main_wt" ]; then
  # main is not checked out anywhere: update the ref directly (fast-forward only).
  if git fetch origin main:main --quiet 2>/dev/null; then
    msg="$msg; local main fast-forwarded"
  else
    msg="$msg; local main diverged from origin/main, left untouched"
  fi
elif [ -z "$(git -C "$main_wt" status --porcelain --untracked-files=no)" ]; then
  if git -C "$main_wt" merge --ff-only origin/main --quiet 2>/dev/null; then
    msg="$msg; main fast-forwarded in $main_wt"
  else
    msg="$msg; main in $main_wt diverged from origin/main, left untouched"
  fi
else
  msg="$msg; main in $main_wt has local changes, left untouched"
fi

branch=$(git branch --show-current)
if [ -n "$branch" ] && [ "$branch" != "main" ]; then
  behind=$(git rev-list --count "HEAD..origin/main" 2>/dev/null || echo "?")
  msg="$msg; $branch is $behind commit(s) behind origin/main"
fi

printf '{"systemMessage": "sync-main: %s"}\n' "$msg"
