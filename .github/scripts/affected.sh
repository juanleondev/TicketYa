#!/usr/bin/env bash
# Prints `true` when something changed since a commit that matters to a deploy or a check, or
# `false`. Turbo decides about packages: a package is affected by its own files, by the workspace
# packages it uses and by its own dependencies in pnpm-lock.yaml.
#
#   affected.sh <base-commit> [package-folder|path/to/file]...
#
#   affected.sh "$base" api web .github/workflows/deploy.yml
#
# Files every package depends on always count. So does an empty or unknown base commit: when in
# doubt, deploy. Needs the full history and the installed dependencies.
set -euo pipefail

base=${1-}
shift || true
cd "$(dirname "$0")/../.."

yes() { echo "affected.sh: $1" >&2; echo true; exit 0; }

[ -n "$base" ] || yes "no commit to compare with"
git merge-base "$base" HEAD >/dev/null 2>&1 || yes "$base is not in this history"

files=(package.json pnpm-workspace.yaml .nvmrc)
filters=()
for target in "$@"; do
  case "$target" in
    */*) files+=("$target") ;;
    # A folder that does not exist yet (or any more) has nothing to deploy.
    *) if [ -f "apps/$target/package.json" ] || [ -f "packages/$target/package.json" ]; then
      filters+=("--filter=@ticketya/$target...[$base]")
    fi ;;
  esac
done

changed=$(git diff --name-only "$base...HEAD" -- "${files[@]}")
[ -z "$changed" ] || yes "changed: ${changed//$'\n'/, }"

if [ ${#filters[@]} -gt 0 ]; then
  packages=$(node_modules/.bin/turbo run build --dry=json "${filters[@]}" | jq -r '.packages | join(", ")')
  [ -z "$packages" ] || yes "affected: $packages"
fi

echo "affected.sh: nothing relevant changed since $base" >&2
echo false
