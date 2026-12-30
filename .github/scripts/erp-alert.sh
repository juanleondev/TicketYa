#!/usr/bin/env bash
# Keeps one open issue per alert, assigned to the owner of the repository, so GitHub emails them.
#
#   erp-alert.sh raise <title> <text>   open the issue, or comment on it when it is open
#   erp-alert.sh clear <title>          close it when the problem is gone
#
# The repository is public: the text must not have data of the business.
# Needs GH_TOKEN with `issues: write`.
set -euo pipefail

action=${1:?usage: erp-alert.sh raise|clear <title> [text]}
title=${2:?usage: erp-alert.sh raise|clear <title> [text]}
issues="repos/$GITHUB_REPOSITORY/issues"
run_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"

number=$(gh api --paginate --slurp "$issues?state=open&per_page=100" |
  jq -r --arg title "$title" '[.[][] | select(.title == $title and .user.login == "github-actions[bot]")][0].number // empty')

case "$action" in
  raise)
    body="${3:?}"$'\n\n'"What to do: [docs/erp/backups.md]($GITHUB_SERVER_URL/$GITHUB_REPOSITORY/blob/main/docs/erp/backups.md#alerts). [Run]($run_url)"
    if [ -n "$number" ]; then
      gh api "$issues/$number/comments" -f body="$body" --jq .html_url
    else
      gh api "$issues" -f title="$title" -f body="$body" -f "assignees[]=$GITHUB_REPOSITORY_OWNER" --jq .html_url
    fi
    ;;
  clear)
    [ -n "$number" ] || exit 0
    gh api "$issues/$number/comments" -f body="Solved. [Run]($run_url)" --jq .html_url
    gh api -X PATCH "$issues/$number" -f state=closed --jq .html_url
    ;;
  *) echo "Unknown action: $action" >&2; exit 1 ;;
esac
